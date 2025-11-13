import { useMessages } from '@opencloud-eu/web-pkg'
import { Resource, SpaceResource } from '@opencloud-eu/web-client'
import { GetFileContentsResponse } from '@opencloud-eu/web-client/webdav'
import { defaultComponentMocks, getComposableWrapper } from '@opencloud-eu/web-test-helpers'
import { mock } from 'vitest-mock-extended'
import { unref } from 'vue'
import * as zip from '@zip.js/zip.js'
import { useUnzipAction } from '../../../src/composables/useUnzipAction'

let getEntriesMock = vi.fn()
let closeMock = vi.fn()

vi.mock('@zip.js/zip.js', () => {
  const BlobReader = vi.fn(class {})
  const BlobWriter = vi.fn(class {})
  const ZipReader = vi.fn(
    class {
      close = closeMock
      getEntries = getEntriesMock
    }
  )
  return { BlobReader, ZipReader, BlobWriter, configure: vi.fn() }
})

describe('unzip action', () => {
  const space = mock<SpaceResource>()

  describe('isVisible', () => {
    it('is false when file is not a zip file', () => {
      getWrapper({
        currentFolder: mock<Resource>({ canUpload: () => true }),
        setup: (action) => {
          const resource = mock<Resource>({ name: 'file.png', mimeType: 'image/png' })
          expect(unref(action).isVisible({ space, resources: [resource] })).toBeFalsy()
        }
      })
    })
    it('is false when user can not upload', () => {
      getWrapper({
        currentFolder: mock<Resource>({ canUpload: () => false }),
        setup: (action) => {
          const resource = mock<Resource>({ name: 'file.zip', mimeType: 'application/zip' })
          expect(unref(action).isVisible({ space, resources: [resource] })).toBeFalsy()
        }
      })
    })
    it('is true when user can upload and resource is a zip file', () => {
      getWrapper({
        currentFolder: mock<Resource>({ canUpload: () => true }),
        setup: (action) => {
          const resource = mock<Resource>({ name: 'file.zip', mimeType: 'application/zip' })
          expect(unref(action).isVisible({ space, resources: [resource] })).toBeTruthy()
        }
      })
    })
    it('is true when user can upload and resource is a tar file', () => {
      getWrapper({
        currentFolder: mock<Resource>({ canUpload: () => true }),
        setup: (action) => {
          const resource = mock<Resource>({ name: 'file.tar', mimeType: 'application/x-tar' })
          expect(unref(action).isVisible({ space, resources: [resource] })).toBeTruthy()
        }
      })
    })
    it('is true when user can upload and resource is a tar.gz file', () => {
      getWrapper({
        currentFolder: mock<Resource>({ canUpload: () => true }),
        setup: (action) => {
          const resource = mock<Resource>({ name: 'file.tar.gz', mimeType: 'application/gzip' })
          expect(unref(action).isVisible({ space, resources: [resource] })).toBeTruthy()
        }
      })
    })
    it('is true when user can upload and resource is a tgz file', () => {
      getWrapper({
        currentFolder: mock<Resource>({ canUpload: () => true }),
        setup: (action) => {
          const resource = mock<Resource>({ name: 'file.tgz', mimeType: 'application/x-compressed-tar' })
          expect(unref(action).isVisible({ space, resources: [resource] })).toBeTruthy()
        }
      })
    })
    it('is true when user can upload and resource is a tar.bz2 file', () => {
      getWrapper({
        currentFolder: mock<Resource>({ canUpload: () => true }),
        setup: (action) => {
          const resource = mock<Resource>({ name: 'file.tar.bz2', mimeType: 'application/x-bzip2' })
          expect(unref(action).isVisible({ space, resources: [resource] })).toBeTruthy()
        }
      })
    })
    it('is true when mime type is unknown but extension is .tar.gz', () => {
      getWrapper({
        currentFolder: mock<Resource>({ canUpload: () => true }),
        setup: (action) => {
          const resource = mock<Resource>({ name: 'file.tar.gz', mimeType: 'application/octet-stream' })
          expect(unref(action).isVisible({ space, resources: [resource] })).toBeTruthy()
        }
      })
    })
  })
  describe('isDisabled', () => {
    it('is false when the resource is <=1024 mb', () => {
      getWrapper({
        setup: (action) => {
          const resource = mock<Resource>({ size: 1000 })
          expect(unref(action).isDisabled({ space, resources: [resource] })).toBeFalsy()
        }
      })
    })
    it('is true when the resource is >1024 mb', () => {
      getWrapper({
        setup: (action) => {
          const resource = mock<Resource>({ size: 1025 * 1000000 })
          expect(unref(action).isDisabled({ space, resources: [resource] })).toBeTruthy()
        }
      })
    })
    it('respects custom maxSizeMB configuration', () => {
      getWrapper({
        maxSizeMB: 512,
        setup: (action) => {
          const resource = mock<Resource>({ size: 513 * 1000000 })
          expect(unref(action).isDisabled({ space, resources: [resource] })).toBeTruthy()
        }
      })
    })
  })
  describe('handler', () => {
    it('shows an error message if an entry is encrypted', () => {
      getWrapper({
        zipEntries: [mock<zip.Entry>({ encrypted: true })],
        setup: async (action) => {
          const resource = mock<Resource>({ name: 'archive.zip', mimeType: 'application/zip' })
          await unref(action).handler({ space, resources: [resource] })

          const { showErrorMessage } = useMessages()
          expect(showErrorMessage).toHaveBeenCalledTimes(1)
        }
      })
    })
    it('shows an error message if extraction fails', () => {
      const zipEntry = mock<zip.Entry>({
        encrypted: false,
        filename: 'filename',
        getData: () => Promise.reject()
      })

      getWrapper({
        zipEntries: [zipEntry],
        setup: async (action) => {
          const resource = mock<Resource>({ name: 'archive.zip', mimeType: 'application/zip' })
          await unref(action).handler({ space, resources: [resource] })

          const { showErrorMessage } = useMessages()
          expect(showErrorMessage).toHaveBeenCalledTimes(1)
        }
      })
    })
    it('adds extracted files to the uppy upload queue and closes the zip reader eventually', () => {
      const zipBlob = new Blob()
      const zipEntry = mock<zip.Entry>({
        encrypted: false,
        filename: 'filename',
        getData: () => Promise.resolve<any>(zipBlob)
      })

      getWrapper({
        zipEntries: [zipEntry],
        setup: async (action, { $clientService, $uppyService }) => {
          const resource = mock<Resource>({ name: 'archive.zip', mimeType: 'application/zip' })
          const rootFolder = { path: '' } as Resource
          $clientService.webdav.createFolder.mockResolvedValue(rootFolder)
          await unref(action).handler({ space, resources: [resource] })

          expect($uppyService.addFiles).toHaveBeenCalledWith([
            expect.objectContaining({ data: zipBlob, name: zipEntry.filename })
          ])
          expect($uppyService.setUploadFolder).toHaveBeenCalledWith(expect.anything(), rootFolder)
          expect(closeMock).toHaveBeenCalledTimes(1)
        }
      })
    })
    it('shows an error message for unsupported archive format', () => {
      getWrapper({
        setup: async (action) => {
          const resource = mock<Resource>({ name: 'file.rar', mimeType: 'application/x-rar' })
          await unref(action).handler({ space, resources: [resource] })

          const { showErrorMessage } = useMessages()
          expect(showErrorMessage).toHaveBeenCalledTimes(1)
        }
      })
    })
  })
})

function getWrapper({
  setup,
  currentFolder = mock<Resource>({ path: '' }),
  zipEntries = [],
  maxSizeMB = 1024
}: {
  setup: (
    instance: ReturnType<typeof useUnzipAction>,
    mocks: ReturnType<typeof defaultComponentMocks>
  ) => void
  currentFolder?: Resource
  zipEntries?: zip.Entry[]
  maxSizeMB?: number
}) {
  closeMock = vi.fn()
  getEntriesMock = vi.fn().mockResolvedValue(zipEntries)

  const mocks = { ...defaultComponentMocks() }
  mocks.$clientService.webdav.getFileContents.mockResolvedValue(
    mock<GetFileContentsResponse>({ response: { data: {} } })
  )
  mocks.$clientService.webdav.createFolder.mockResolvedValue(mock<Resource>())

  return {
    wrapper: getComposableWrapper(
      () => {
        const instance = useUnzipAction(maxSizeMB)
        setup(instance, mocks)
      },
      {
        mocks,
        provide: mocks,
        pluginOptions: {
          piniaOptions: { resourcesStore: { currentFolder } }
        }
      }
    )
  }
}
