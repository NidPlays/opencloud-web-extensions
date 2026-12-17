import {
  ApplicationSetupOptions,
  dirname,
  FileAction,
  FileActionOptions,
  formatFileSize,
  OcMinimalUppyFile,
  resolveFileNameDuplicate,
  UppyService,
  useClientService,
  useLoadingService,
  useMessages,
  useResourcesStore,
  useService,
  useUserStore
} from '@opencloud-eu/web-pkg'
import { computed, unref } from 'vue'
import { useGettext } from 'vue3-gettext'
import { extractNameWithoutExtension, urlJoin } from '@opencloud-eu/web-client'
import * as zip from '@zip.js/zip.js'
import workerUrl from '@zip.js/zip.js/dist/zip-web-worker.js?worker&url'
import untar from 'js-untar'
import pako from 'pako'

const SUPPORTED_MIME_TYPES = [
  'application/zip',
  'application/x-tar',
  'application/gzip',
  'application/x-gzip',
  'application/x-compressed-tar',
  'application/x-bzip2',
  'application/x-bzip'
]
const SUPPORTED_EXTENSIONS = ['.zip', '.tar', '.tar.gz', '.tgz', '.tar.bz2', '.tbz2']
const DEFAULT_MAX_ARCHIVE_SIZE_MB = 1024 // in mb (1GB)

type ArchiveType = 'zip' | 'tar' | 'tar.gz' | 'tar.bz2'

// uppy's convention for directory-upload metadata on the file object. mirrors the
// (non-exported) FileWithPath in web/packages/web-pkg/src/services/uppy/uppyService.ts.
// uppyService.getRelativeFilePath reads .relativePath from file.data.
type FileWithPath = File & { relativePath?: string }

// builds the uppy file for an extracted entry, keeping its folder structure
const toUppyFile = (
  filename: string,
  blob: Blob,
  lastModified: number,
  uploadId: string
): OcMinimalUppyFile => {
  const path = dirname(filename)
  const name = path === '.' ? filename : filename.substring(path.length + 1)

  // Blob has no lastModified, web would send mtime=NaN which the server rejects
  const data: FileWithPath = new File([blob], name, { lastModified })

  if (path !== '.') {
    // attach relativePath to the data blob so uppyService preserves
    // the subfolder structure when uploading the extracted files.
    data.relativePath = urlJoin(path, name)
  }

  return {
    name,
    data,
    meta: { uploadId }
  } as unknown as OcMinimalUppyFile
}

export const useUnzipAction = ({ applicationConfig }: ApplicationSetupOptions) => {
  const { $gettext, current: currentLanguage } = useGettext()
  // admins can change the limit via the app config, e.g. `unzip: { config: { maxArchiveSize: 1000000000 } }`
  const configuredMaxSize = Number(applicationConfig?.maxArchiveSize)
  const maxSize = configuredMaxSize > 0 ? configuredMaxSize : DEFAULT_MAX_ARCHIVE_SIZE_MB * 1000000
  const clientService = useClientService()
  const loadingService = useLoadingService()
  const userStore = useUserStore()
  const resourcesStore = useResourcesStore()
  const { showErrorMessage } = useMessages()
  const uppyService = useService<UppyService>('$uppyService')

  const createRootFolder = async ({ space, resources }: FileActionOptions) => {
    const archiveName = extractNameWithoutExtension(resources[0])
    let folderName = archiveName
    if (resourcesStore.resources.some((r) => r.isFolder && r.name === folderName)) {
      folderName = resolveFileNameDuplicate(archiveName, '', resourcesStore.resources)
    }
    const path = urlJoin(resourcesStore.currentFolder.path, folderName)
    const resource = await clientService.webdav.createFolder(unref(space), { path })
    resourcesStore.upsertResource(resource)
    return resource
  }

  const getFileBlob = async ({ space, resources }: FileActionOptions) => {
    const { response } = await clientService.webdav.getFileContents(
      space,
      { path: resources[0].path },
      { responseType: 'blob' }
    )
    return new File([response.data], resources[0].name)
  }

  // the action is only visible for supported archives, so anything that is
  // not recognized as a tar archive is handled as zip
  const getArchiveType = (fileName: unknown, mimeType: unknown): ArchiveType => {
    const lowerName = typeof fileName === 'string' ? fileName.toLowerCase() : ''
    const lowerMime = typeof mimeType === 'string' ? mimeType.toLowerCase() : ''

    if (lowerMime === 'application/zip' || lowerName.endsWith('.zip')) {
      return 'zip'
    }
    if (
      lowerName.endsWith('.tar.gz') ||
      lowerName.endsWith('.tgz') ||
      lowerMime.includes('gzip') ||
      lowerMime.includes('x-compressed-tar')
    ) {
      return 'tar.gz'
    }
    if (
      lowerName.endsWith('.tar.bz2') ||
      lowerName.endsWith('.tbz2') ||
      lowerMime.includes('bzip')
    ) {
      return 'tar.bz2'
    }
    if (lowerMime === 'application/x-tar' || lowerName.endsWith('.tar')) {
      return 'tar'
    }
    return 'zip'
  }

  const extractTarArchive = async (
    arrayBuffer: ArrayBuffer,
    uploadId: string
  ): Promise<OcMinimalUppyFile[]> => {
    const files = await untar(arrayBuffer)
    return files
      .filter((file) => file.type !== '5') // Filter out directories (type '5')
      .map((file) =>
        toUppyFile(
          file.name,
          new Blob([file.buffer]),
          file.mtime > 0 ? file.mtime * 1000 : Date.now(),
          uploadId
        )
      )
  }

  const extractTarGzArchive = (
    arrayBuffer: ArrayBuffer,
    uploadId: string
  ): Promise<OcMinimalUppyFile[]> => {
    // Decompress gzip first
    const decompressed = pako.ungzip(new Uint8Array(arrayBuffer))
    // Then extract tar
    return extractTarArchive(decompressed.buffer as ArrayBuffer, uploadId)
  }

  const extractZipArchive = async (
    fileBlob: File,
    uploadId: string
  ): Promise<OcMinimalUppyFile[] | null> => {
    let zipReader: zip.ZipReader<zip.BlobReader>

    try {
      zip.configure({
        chunkSize: 128,
        useWebWorkers: true,
        workerURI: workerUrl
      })

      const blobReader = new zip.BlobReader(fileBlob)
      zipReader = new zip.ZipReader(blobReader)
      const entries = await zipReader.getEntries()

      // password protected archives currently cannot be extracted
      if (entries.some(({ encrypted }) => encrypted)) {
        showErrorMessage({
          title: $gettext('Password protected archives cannot be extracted'),
          errors: [new Error()]
        })
        return null
      }

      // unzip and convert to UppyFile's
      const promises = entries
        .filter(({ filename }) => !filename.endsWith('/'))
        .map<Promise<OcMinimalUppyFile | void>>((result) => {
          const writer = new zip.BlobWriter()
          return (result as zip.FileEntry)
            .getData(writer)
            .then((blob) =>
              toUppyFile(
                result.filename,
                blob,
                result.lastModDate?.getTime() || Date.now(),
                uploadId
              )
            )
        })

      return (await Promise.all(promises)) as OcMinimalUppyFile[]
    } finally {
      if (zipReader) {
        zipReader.close()
      }
    }
  }

  const handler = async ({ space, resources }: FileActionOptions) => {
    try {
      const archiveType = getArchiveType(resources[0].name, resources[0].mimeType)

      if (archiveType === 'tar.bz2') {
        showErrorMessage({
          title: $gettext('Bzip2 archives are not yet supported'),
          errors: [new Error()]
        })
        return
      }

      const fileBlob = await getFileBlob({ space, resources })
      const uploadId = crypto.randomUUID()

      // Extract based on archive type
      let filesToUpload: OcMinimalUppyFile[] | null
      if (archiveType === 'tar') {
        filesToUpload = await extractTarArchive(await fileBlob.arrayBuffer(), uploadId)
      } else if (archiveType === 'tar.gz') {
        filesToUpload = await extractTarGzArchive(await fileBlob.arrayBuffer(), uploadId)
      } else {
        filesToUpload = await extractZipArchive(fileBlob, uploadId)
      }

      if (!filesToUpload) {
        return
      }

      const folder = await createRootFolder({ space, resources })
      uppyService.setUploadFolder(uploadId, folder)
      uppyService.addFiles(filesToUpload)
    } catch (error) {
      showErrorMessage({ title: $gettext('Failed to extract archive'), errors: [error] })
    }
  }

  const action = computed<FileAction>(() => {
    return {
      name: 'extract-archive',
      icon: 'inbox-unarchive',
      handler: (args) => loadingService.addTask(() => handler(args)),
      label: () => {
        return $gettext('Extract here')
      },
      isDisabled: ({ resources }) => {
        const archiveSize = Number(resources[0].size || 0)
        return archiveSize > maxSize
      },
      disabledTooltip: () =>
        $gettext('Archive exceeds the maximum size of %{maxSize}', {
          maxSize: formatFileSize(maxSize, currentLanguage)
        }),
      isVisible: ({ resources }) => {
        if (resources.length !== 1) {
          return false
        }
        if (!resourcesStore.currentFolder?.canUpload({ user: userStore.user })) {
          return false
        }
        // Check both mime type and file extension
        const { name, mimeType } = resources[0]
        const fileName = typeof name === 'string' ? name.toLowerCase() : ''
        return (
          SUPPORTED_MIME_TYPES.includes(mimeType) ||
          SUPPORTED_EXTENSIONS.some((extension) => fileName.endsWith(extension))
        )
      },
      componentType: 'button',
      class: 'oc-files-actions-extract-archive'
    }
  })

  return action
}
