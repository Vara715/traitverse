import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'

const args = process.argv.slice(2)
const readArg = (flag, fallback) => {
  const idx = args.indexOf(flag)
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback
}

const bundleDir = resolve(readArg('--bundle-dir', 'apps/desktop/src-tauri/target/release/bundle'))
const outDir = resolve(readArg('--out-dir', 'apps/desktop/artifacts'))
const allowedExts = ['.deb', '.AppImage', '.exe', '.dmg']

function walkFiles(dir) {
  if (!existsSync(dir)) return []
  const found = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      found.push(...walkFiles(full))
    } else if (entry.isFile() && allowedExts.some((ext) => entry.name.endsWith(ext))) {
      found.push(full)
    }
  }
  return found.sort()
}

const artifacts = walkFiles(bundleDir)
if (artifacts.length === 0) {
  console.error(`No desktop installer artifacts (${allowedExts.join(', ')}) found under ${bundleDir}`)
  process.exit(1)
}

mkdirSync(outDir, { recursive: true })
const checksumLines = []
for (const src of artifacts) {
  const name = basename(src)
  const dest = join(outDir, name)
  copyFileSync(src, dest)
  const size = statSync(dest).size
  const digest = createHash('sha256').update(readFileSync(dest)).digest('hex')
  checksumLines.push(`${digest}  ${name}`)
  console.info(`Collected ${name} (${size} bytes, sha256=${digest})`)
}

writeFileSync(join(outDir, 'SHA256SUMS.txt'), `${checksumLines.join('\n')}\n`, 'utf8')
console.info(`Wrote ${join(outDir, 'SHA256SUMS.txt')}`)
