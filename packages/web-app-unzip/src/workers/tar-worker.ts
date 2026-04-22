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

interface TarEntry {
  name: string
  type: string
  size: number
  buffer: ArrayBuffer
}

/**
 * Inline TAR parser — avoids js-untar which references `window` and
 * spawns nested workers, both of which break inside a web worker context.
 */
function parseTar(buffer: ArrayBuffer): TarEntry[] {
  const BLOCK_SIZE = 512
  const view = new Uint8Array(buffer)
  const entries: TarEntry[] = []
  let offset = 0

  const decoder = new TextDecoder('utf-8')

  while (offset + BLOCK_SIZE <= view.length) {
    const header = view.subarray(offset, offset + BLOCK_SIZE)

    // Two consecutive zero blocks mark end of archive
    if (header.every((b) => b === 0)) {
      break
    }

    // File name: bytes 0–99 (may be extended by prefix at 345–499)
    const prefix = decoder.decode(header.subarray(345, 500)).replace(/\0+$/, '')
    const rawName = decoder.decode(header.subarray(0, 100)).replace(/\0+$/, '')
    const name = prefix ? `${prefix}/${rawName}` : rawName

    // File size: bytes 124–135 (octal, null-terminated)
    const sizeStr = decoder.decode(header.subarray(124, 136)).replace(/\0+$/, '').trim()
    const size = sizeStr.length > 0 ? parseInt(sizeStr, 8) : 0

    // Type flag: byte 156
    const type = String.fromCharCode(header[156])

    offset += BLOCK_SIZE

    if (size > 0) {
      const fileData = buffer.slice(offset, offset + size)
      entries.push({ name, type, size, buffer: fileData })
      // Data blocks are padded to 512-byte boundaries
      offset += Math.ceil(size / BLOCK_SIZE) * BLOCK_SIZE
    } else {
      entries.push({ name, type, size: 0, buffer: new ArrayBuffer(0) })
    }
  }

  return entries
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

    // Extract TAR using inline parser
    const files = parseTar(tarBuffer)

    // Filter out directories (type '5') and entries with empty names
    const extractedFiles = files
      .filter((file) => file.type !== '5' && file.name.length > 0)
      .map((file) => ({
        name: file.name,
        buffer: file.buffer
      }))

    const response: TarWorkerResponse = {
      type: 'success',
      files: extractedFiles
    }

    // Transfer ArrayBuffers for better performance
    const transferList = extractedFiles.map((f) => f.buffer)
    self.postMessage(response, { transfer: transferList })
  } catch (error) {
    const response: TarWorkerResponse = {
      type: 'error',
      error: error instanceof Error ? error.message : 'Unknown error during extraction'
    }
    self.postMessage(response)
  }
}
