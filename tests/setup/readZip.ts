import { crc32, inflateRawSync } from 'node:zlib'

/**
 * Read a .zip back, from its central directory, the way an unzip tool does.
 * For tests of main/services/zipWriter.ts and the bug report bundle. Checks
 * every CRC, so a file that would fail to extract fails here.
 */
export function readZip(buf: Buffer): Map<string, Buffer> {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  if (eocd < 0) throw new Error('no end of central directory')
  const count = buf.readUInt16LE(eocd + 10)
  let at = buf.readUInt32LE(eocd + 16)
  const out = new Map<string, Buffer>()
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error(`bad central record ${i}`)
    const method = buf.readUInt16LE(at + 10)
    const crc = buf.readUInt32LE(at + 16)
    const packed = buf.readUInt32LE(at + 20)
    const size = buf.readUInt32LE(at + 24)
    const nameLen = buf.readUInt16LE(at + 28)
    const extraLen = buf.readUInt16LE(at + 30)
    const commentLen = buf.readUInt16LE(at + 32)
    const local = buf.readUInt32LE(at + 42)
    const name = buf.subarray(at + 46, at + 46 + nameLen).toString('utf8')
    if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error(`bad local header for ${name}`)
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
    const body = buf.subarray(start, start + packed)
    const data = method === 8 ? inflateRawSync(body) : Buffer.from(body)
    if (data.length !== size) throw new Error(`size mismatch for ${name}`)
    if ((crc32(data) >>> 0) !== crc) throw new Error(`crc mismatch for ${name}`)
    out.set(name, data)
    at += 46 + nameLen + extraLen + commentLen
  }
  return out
}
