import untar from 'js-untar'
import pako from 'pako'
import bzip2 from 'bzip2'

export interface TarWorkerMessage {
  type: 'extract'
  archiveType: 'tar' | 'tar.gz' | 'tar.bz2'
  arrayBuffer: ArrayBuffer
}

export interface TarWorkerResponse {
  type: 'success' | 'error'
  files?: Array<{
    name: string
    buffer: ArrayBuffer
  }>
  error?: string
}

self.onmessage = async (e: MessageEvent<TarWorkerMessage>) => {
  try {
    const { archiveType, arrayBuffer } = e.data

    let tarBuffer: ArrayBuffer = arrayBuffer

    // Decompress if needed
    if (archiveType === 'tar.gz') {
      const decompressed = pako.ungzip(new Uint8Array(arrayBuffer))
      tarBuffer = decompressed.buffer
    } else if (archiveType === 'tar.bz2') {
      const compressed = new Uint8Array(arrayBuffer)
      const decompressed = bzip2.simple(bzip2.array(compressed))
      tarBuffer = decompressed.buffer as ArrayBuffer
    }

    // Extract TAR
    const files = await untar(tarBuffer)

    // Filter out directories and convert to transferable format
    const extractedFiles = files
      .filter((file) => file.type !== '5') // Filter out directories
      .map((file) => ({
        name: file.name,
        buffer: file.buffer
      }))

    const response: TarWorkerResponse = {
      type: 'success',
      files: extractedFiles
    }

    // Transfer ArrayBuffers for better performance
    const transferList = extractedFiles.map(f => f.buffer)
    self.postMessage(response, { transfer: transferList })
  } catch (error) {
    const response: TarWorkerResponse = {
      type: 'error',
      error: error instanceof Error ? error.message : 'Unknown error during extraction'
    }
    self.postMessage(response)
  }
}
