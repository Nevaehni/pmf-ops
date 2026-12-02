#!/usr/bin/env node
// Exports the PMF Ops app icons from their SVG masters.
//
//   build/icon.svg        the symbol, used from 40 px up
//   build/icon-small.svg  the same symbol with heavier parts, for 16 to 32 px,
//                         where the full one's prompt would blur
//
// Writes build/icon.png (1024, Linux), build/icon.ico (Windows),
// build/icon.icns (macOS), resources/icon.png (512, the window and
// notifications) and resources/tray.png (32, the notification area).
//
// Renders with Playwright's Chromium, which is not a dependency of this
// repository: run it where Playwright is installed, or after
// `npm i --no-save playwright && npx playwright install chromium`.
//
//   node scripts/export-icons.mjs

import { readFileSync, writeFileSync } from 'node:fs'

const LARGE = readFileSync('build/icon.svg', 'utf8')
const SMALL = readFileSync('build/icon-small.svg', 'utf8')
/** The size where the full symbol takes over from the small one. */
const SMALL_UNTIL = 32

let playwright
try {
  playwright = await import('playwright')
} catch {
  console.error('Playwright is needed to render the icons; see the comment at the top of this script.')
  process.exit(1)
}

const browser = await playwright.chromium.launch()
// One large viewport, cropped to each size: Chromium does not paint a
// viewport as small as 16 px, and an icon taken from one comes out empty.
const page = await browser.newPage({ viewport: { width: 1024, height: 1024 } })
const cache = new Map()

/** A transparent PNG of the symbol at `size` px. */
async function png(size) {
  if (cache.has(size)) return cache.get(size)
  const svg = size <= SMALL_UNTIL ? SMALL : LARGE
  const src = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
  await page.setContent(
    `<html><body style="margin:0;background:transparent"><img src="${src}" width="${size}" height="${size}" style="display:block"></body></html>`
  )
  // Loaded is not painted: wait for the image to decode and a frame to draw it.
  await page.evaluate(async () => {
    await document.images[0].decode()
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
  })
  const buf = await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } })
  cache.set(size, buf)
  return buf
}

/** An ICO of PNG images, which every Windows since Vista reads. */
function ico(images) {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(images.length, 4)
  const dir = Buffer.alloc(16 * images.length)
  let offset = 6 + dir.length
  images.forEach(({ size, data }, i) => {
    const o = i * 16
    dir.writeUInt8(size >= 256 ? 0 : size, o)
    dir.writeUInt8(size >= 256 ? 0 : size, o + 1)
    dir.writeUInt8(0, o + 2)
    dir.writeUInt8(0, o + 3)
    dir.writeUInt16LE(1, o + 4)
    dir.writeUInt16LE(32, o + 6)
    dir.writeUInt32LE(data.length, o + 8)
    dir.writeUInt32LE(offset, o + 12)
    offset += data.length
  })
  return Buffer.concat([header, dir, ...images.map((i) => i.data)])
}

/** An ICNS of PNG images, by OSType. */
function icns(entries) {
  const parts = entries.map(({ type, data }) => {
    const head = Buffer.alloc(8)
    head.write(type, 0, 'ascii')
    head.writeUInt32BE(data.length + 8, 4)
    return Buffer.concat([head, data])
  })
  const body = Buffer.concat(parts)
  const head = Buffer.alloc(8)
  head.write('icns', 0, 'ascii')
  head.writeUInt32BE(body.length + 8, 4)
  return Buffer.concat([head, body])
}

const icoSizes = [16, 20, 24, 32, 40, 48, 64, 128, 256]
// One at a time: every size is drawn on the same page.
const icoImages = []
for (const size of icoSizes) icoImages.push({ size, data: await png(size) })
writeFileSync('build/icon.ico', ico(icoImages))

const icnsTypes = [
  ['icp4', 16],
  ['icp5', 32],
  ['icp6', 64],
  ['ic07', 128],
  ['ic08', 256],
  ['ic09', 512],
  ['ic10', 1024],
  ['ic11', 32],
  ['ic12', 64],
  ['ic13', 256],
  ['ic14', 512]
]
const icnsEntries = []
for (const [type, size] of icnsTypes) icnsEntries.push({ type, data: await png(size) })
writeFileSync('build/icon.icns', icns(icnsEntries))

writeFileSync('build/icon.png', await png(1024))
writeFileSync('resources/icon.png', await png(512))
writeFileSync('resources/tray.png', await png(32))

await browser.close()
console.log('wrote build/icon.png, build/icon.ico, build/icon.icns, resources/icon.png, resources/tray.png')
