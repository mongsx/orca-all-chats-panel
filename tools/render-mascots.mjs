// Renders Orca's bot mascots (src/shared/bot-mascots/<ID>.svg in github.com/stablyai/orca, MIT)
// to the small PNGs the panel draws: a components panel's Image only takes png/jpg/webp files
// inside the plugin. Not part of the plugin at run time.
//
//   node tools/render-mascots.mjs <folder with the <ID>.svg files> <folder where `npm i sharp` ran>
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const [svgDir, sharpDir] = process.argv.slice(2)
if (!svgDir || !sharpDir) throw new Error('usage: render-mascots.mjs <svgDir> <sharpDir>')
const sharp = createRequire(path.join(path.resolve(sharpDir), 'package.json'))('sharp')
/** The panel draws them at about 24 CSS pixels; 64 covers 2x and a little more. */
const SIZE = 64
const out = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', 'assets', 'mascots')
for (const file of readdirSync(svgDir).filter((f) => /^[A-Z][0-9]\.svg$/.test(f)).sort()) {
  const png = await sharp(readFileSync(path.join(svgDir, file)), { density: 300 })
    .resize(SIZE, SIZE, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png({ compressionLevel: 9, palette: true, quality: 90 })
    .toBuffer()
  writeFileSync(path.join(out, file.replace('.svg', '.png')), png)
  console.log(file, png.length)
}
