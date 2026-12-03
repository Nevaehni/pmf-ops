import { crc32, deflateRawSync } from 'node:zlib'

// A minimal .zip writer: enough for the bug report bundle, which is a handful
// of small text files made in memory and saved once.
//
// Not a dependency. None of the packages already installed writes a zip, and
// the format for this case is short: per file a local header, the deflated
// bytes and a central-directory record, then one end record. No zip64 (the
// bundle is a few MB at most; `zipFiles` refuses anything that would need it),
// no encryption, no streaming. Names are UTF-8 and flagged as such (bit 11),
// so a reader shows them as written.

export interface ZipEntry {
  /** Path inside the archive, with forward slashes. */
  name: string
  data: string | Buffer
  /** Defaults to now. */
  date?: Date
}

const LIMIT = 0xffff_fffe

/** MS-DOS time and date, which is what the format stores. Local time, 2 s resolution. */
function dosTime(d: Date): { time: number; date: number } {
  const year = Math.max(1980, d.getFullYear())
  return {
    time: ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | (Math.floor(d.getSeconds() / 2) & 0x1f),
    date: (((year - 1980) & 0x7f) << 9) | (((d.getMonth() + 1) & 0x0f) << 5) | (d.getDate() & 0x1f)
  }
}

export function zipFiles(entries: ZipEntry[]): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  const seen = new Set<string>()
  for (const e of entries) {
    const name = e.name.replace(/\\/g, '/').replace(/^\/+/, '')
    if (!name || name.split('/').includes('..')) throw new Error(`Not a valid name inside a zip: ${e.name}`)
    if (seen.has(name)) throw new Error(`Two files named ${name}`)
    seen.add(name)
    const nameBytes = Buffer.from(name, 'utf8')
    const raw = typeof e.data === 'string' ? Buffer.from(e.data, 'utf8') : e.data
    const packed = deflateRawSync(raw, { level: 9 })
    // Stored when deflate does not help (already-compressed data such as PNG).
    const stored = packed.length >= raw.length
    const body = stored ? raw : packed
    if (raw.length > LIMIT || offset > LIMIT) throw new Error('The bundle is too large for a zip without zip64.')
    const crc = crc32(raw) >>> 0
    const { time, date } = dosTime(e.date ?? new Date())
    const method = stored ? 0 : 8

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4) // version needed: 2.0
    local.writeUInt16LE(0x0800, 6) // UTF-8 names
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(time, 10)
    local.writeUInt16LE(date, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    local.writeUInt16LE(0, 28)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    // Made by 2.0 on Unix, so the mode below is read: an ordinary file,
    // rw-r--r--. Windows readers ignore it.
    central.writeUInt16LE((3 << 8) | 20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt16LE(time, 12)
    central.writeUInt16LE(date, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(body.length, 20)
    central.writeUInt32LE(raw.length, 24)
    central.writeUInt16LE(nameBytes.length, 28)
    // extra, comment, disk start, internal attrs: zero
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38)
    central.writeUInt32LE(offset, 42)

    locals.push(local, nameBytes, body)
    centrals.push(central, nameBytes)
    offset += local.length + nameBytes.length + body.length
  }
  const dir = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(seen.size, 8)
  end.writeUInt16LE(seen.size, 10)
  end.writeUInt32LE(dir.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, dir, end])
}
