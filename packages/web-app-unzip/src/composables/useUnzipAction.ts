import {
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
import * as uuid from 'uuid'
import * as zip from '@zip.js/zip.js'
import zipWorkerUrl from '@zip.js/zip.js/dist/zip-web-worker.js?worker&url'
import TarWorker from '../workers/tar-worker?worker'
import type { TarWorkerMessage, TarWorkerResponse } from '../workers/tar-worker'

const SUPPORTED_MIME_TYPES = [
  'application/zip',
  'application/x-tar',
  'application/gzip',
  'application/x-gzip',
  'application/x-compressed-tar',
  'application/x-bzip2',
  'application/x-bzip'
]

export const useUnzipAction = (maxSizeMB: number) => {
  const { $gettext, current: currentLanguage } = useGettext()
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

  const getArchiveType = (fileName: string, mimeType: string): 'zip' | 'tar' | 'tar.gz' | 'tar.bz2' | null => {
    const lowerName = fileName.toLowerCase()
    const lowerMime = mimeType.toLowerCase()

    if (lowerMime === 'application/zip' || lowerName.endsWith('.zip')) {
      return 'zip'
    }
    if (lowerName.endsWith('.tar.gz') || lowerName.endsWith('.tgz') ||
        lowerMime === 'application/x-compressed-tar') {
      return 'tar.gz'
    }
    if (lowerName.endsWith('.tar.bz2') || lowerName.endsWith('.tbz2')) {
      return 'tar.bz2'
    }
    // Fall back to MIME-based detection for gzip/bzip only if the extension
    // looks tar-related, to avoid misclassifying standalone .gz/.bz2 files.
    if ((lowerMime.includes('gzip') || lowerMime.includes('x-compressed-tar')) &&
        (lowerName.includes('.tar') || lowerName.endsWith('.tgz'))) {
      return 'tar.gz'
    }
    if (lowerMime.includes('bzip') &&
        (lowerName.includes('.tar') || lowerName.endsWith('.tbz2'))) {
      return 'tar.bz2'
    }
    if (lowerMime === 'application/x-tar' || lowerName.endsWith('.tar')) {
      return 'tar'
    }
    return null
  }

  const extractTarWithWorker = async (
    arrayBuffer: ArrayBuffer,
    archiveType: 'tar' | 'tar.gz' | 'tar.bz2'
  ): Promise<OcMinimalUppyFile[]> => {
    return new Promise((resolve, reject) => {
      const worker = new TarWorker()

      worker.onmessage = (e: MessageEvent<TarWorkerResponse>) => {
        const response = e.data

        if (response.type === 'error') {
          worker.terminate()
          reject(new Error(response.error || 'Unknown error during extraction'))
          return
        }

        if (response.type === 'success') {
          const files = response.files ?? []
          const uppyFiles = files.map((file) => {
            const path = dirname(file.name)
            const name = path === '.' ? file.name : file.name.substring(path.length + 1)

            return {
              name,
              data: new Blob([file.buffer]),
              meta: {
                ...(path !== '.' && { webkitRelativePath: file.name })
              }
            } as unknown as OcMinimalUppyFile
          })

          worker.terminate()
          resolve(uppyFiles)
        }
      }

      worker.onerror = (error) => {
        worker.terminate()
        reject(error)
      }

      const message: TarWorkerMessage = {
        type: 'extract',
        archiveType,
        arrayBuffer
      }

      worker.postMessage(message, { transfer: [arrayBuffer] })
    })
  }

  const extractZipArchive = async (fileBlob: File): Promise<OcMinimalUppyFile[]> => {
    let zipReader: zip.ZipReader<zip.BlobReader>

    try {
      zip.configure({
        chunkSize: 128,
        useWebWorkers: true,
        workerURI: zipWorkerUrl
      })

      const blobReader = new zip.BlobReader(fileBlob)
      zipReader = new zip.ZipReader(blobReader)
      const entries = await zipReader.getEntries()

      // password protected archives currently cannot be extracted
      if (entries.some(({ encrypted }) => encrypted)) {
        throw new Error('Password protected archives cannot be extracted')
      }

      // unzip and convert to UppyFile's
      const promises = entries
        .filter(({ filename }) => !filename.endsWith('/'))
        .map<Promise<OcMinimalUppyFile | void>>((result) => {
          const writer = new zip.BlobWriter()
          return (result as zip.FileEntry).getData(writer).then((data) => {
            const path = dirname(result.filename)
            const name = path === '.' ? result.filename : result.filename.substring(path.length + 1)

            return {
              name,
              data,
              meta: {
                ...(path !== '.' && { webkitRelativePath: urlJoin(path, name) })
              }
            } as unknown as OcMinimalUppyFile
          })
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
      const fileBlob = await getFileBlob({ space, resources })
      const archiveType = getArchiveType(resources[0].name, resources[0].mimeType)

      if (!archiveType) {
        showErrorMessage({
          title: $gettext('Unsupported archive format'),
          errors: [new Error()]
        })
        return
      }

      let filesToUpload: OcMinimalUppyFile[]

      // Extract based on archive type
      if (archiveType === 'zip') {
        filesToUpload = await extractZipArchive(fileBlob)
      } else if (archiveType === 'tar' || archiveType === 'tar.gz' || archiveType === 'tar.bz2') {
        const arrayBuffer = await fileBlob.arrayBuffer()
        filesToUpload = await extractTarWithWorker(arrayBuffer, archiveType)
      } else {
        showErrorMessage({
          title: $gettext('Unsupported archive format'),
          errors: [new Error()]
        })
        return
      }

      const folder = await createRootFolder({ space, resources })
      const uploadId = uuid.v4()

      // Add uploadId to all files
      filesToUpload.forEach(file => {
        file.meta = { ...file.meta, uploadId }
      })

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
        const maxSize = maxSizeMB * 1000000
        return archiveSize > maxSize
      },
      disabledTooltip: () =>
        $gettext('Archive exceeds the maximum size of %{maxSize}', {
          maxSize: formatFileSize(maxSizeMB * 1000000, currentLanguage)
        }),
      isVisible: ({ resources }) => {
        if (resources.length !== 1) {
          return false
        }
        if (!resourcesStore.currentFolder?.canUpload({ user: userStore.user })) {
          return false
        }
        // Check both mime type and file extension
        const fileName = resources[0].name.toLowerCase()
        const mimeType = resources[0].mimeType
        return SUPPORTED_MIME_TYPES.includes(mimeType) ||
               fileName.endsWith('.zip') ||
               fileName.endsWith('.tar') ||
               fileName.endsWith('.tar.gz') ||
               fileName.endsWith('.tgz') ||
               fileName.endsWith('.tar.bz2') ||
               fileName.endsWith('.tbz2')
      },
      componentType: 'button',
      class: 'oc-files-actions-extract-archive'
    }
  })

  return action
}
