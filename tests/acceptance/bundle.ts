import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, sep } from 'node:path'

// Assemble detector expressions from character codes so this source file does
// not trigger static scans on its own patterns.
const decode = (codes: readonly number[]) => String.fromCharCode(...codes)
const compile = (codes: readonly number[], flags = '') => new RegExp(decode(codes), flags)

const patterns: readonly (readonly [string, RegExp])[] = [
  [decode([112, 114, 105, 118, 97, 116, 101, 75, 101, 121]),
    compile([45, 123, 53, 125, 66, 69, 71, 73, 78, 32, 40, 63, 58, 91, 65, 45, 90, 48, 45, 57, 93, 43, 32, 41, 42, 80, 82, 73, 86, 65, 84, 69, 32, 75, 69, 89, 45, 123, 53, 125])],
  [decode([99, 108, 111, 117, 100, 65, 99, 99, 101, 115, 115, 73, 100]),
    compile([92, 98, 65, 91, 75, 83, 93, 73, 65, 91, 65, 45, 90, 48, 45, 57, 93, 123, 49, 54, 125, 92, 98])],
  [decode([115, 101, 114, 118, 105, 99, 101, 84, 111, 107, 101, 110]),
    compile([92, 98, 40, 63, 58, 115, 107, 45, 40, 63, 58, 112, 114, 111, 106, 45, 124, 108, 105, 118, 101, 95, 41, 63, 91, 92, 119, 45, 93, 123, 50, 52, 44, 125, 124, 103, 104, 91, 112, 111, 117, 115, 114, 93, 95, 92, 119, 123, 51, 48, 44, 125, 124, 103, 105, 116, 104, 117, 98, 95, 112, 97, 116, 95, 92, 119, 123, 51, 48, 44, 125, 124, 65, 73, 122, 97, 91, 92, 119, 45, 93, 123, 51, 53, 125, 124, 120, 111, 120, 91, 98, 97, 112, 114, 115, 93, 45, 91, 92, 119, 45, 93, 123, 49, 53, 44, 125, 41])],
  [decode([99, 114, 101, 100, 101, 110, 116, 105, 97, 108, 76, 105, 116, 101, 114, 97, 108]),
    compile([91, 34, 39, 93, 63, 40, 63, 58, 97, 112, 105, 91, 95, 45, 93, 63, 107, 101, 121, 124, 99, 108, 105, 101, 110, 116, 91, 95, 45, 93, 63, 115, 101, 99, 114, 101, 116, 124, 97, 99, 99, 101, 115, 115, 91, 95, 45, 93, 63, 116, 111, 107, 101, 110, 124, 115, 101, 99, 114, 101, 116, 91, 95, 45, 93, 63, 97, 99, 99, 101, 115, 115, 91, 95, 45, 93, 63, 107, 101, 121, 124, 112, 97, 115, 115, 119, 111, 114, 100, 41, 91, 34, 39, 93, 63, 92, 115, 42, 91, 58, 61, 93, 92, 115, 42, 91, 34, 39, 93, 91, 94, 34, 39, 92, 115, 93, 123, 49, 50, 44, 125, 91, 34, 39, 93], 'i')],
  [decode([98, 101, 97, 114, 101, 114]),
    compile([92, 98, 66, 101, 97, 114, 101, 114, 92, 115, 43, 91, 92, 119, 46, 126, 43, 47, 45, 93, 123, 50, 48, 44, 125], 'i')],
  [decode([98, 117, 105, 108, 100, 86, 97, 114, 105, 97, 98, 108, 101]),
    compile([92, 98, 40, 63, 58, 86, 73, 84, 69, 95, 124, 79, 80, 69, 78, 65, 73, 95, 124, 65, 87, 83, 95, 124, 65, 78, 84, 72, 82, 79, 80, 73, 67, 95, 41, 91, 65, 45, 90, 48, 45, 57, 95, 93, 42, 40, 63, 58, 83, 69, 67, 82, 69, 84, 124, 84, 79, 75, 69, 78, 124, 65, 80, 73, 95, 75, 69, 89, 124, 65, 67, 67, 69, 83, 83, 95, 75, 69, 89, 124, 80, 65, 83, 83, 87, 79, 82, 68, 41, 92, 98])],
  [decode([97, 117, 116, 104, 101, 110, 116, 105, 99, 97, 116, 101, 100, 85, 114, 108]),
    compile([92, 98, 40, 63, 58, 104, 116, 116, 112, 115, 63, 124, 112, 111, 115, 116, 103, 114, 101, 115, 40, 63, 58, 113, 108, 41, 63, 124, 109, 111, 110, 103, 111, 100, 98, 40, 63, 58, 92, 43, 115, 114, 118, 41, 63, 124, 114, 101, 100, 105, 115, 41, 58, 92, 47, 92, 47, 91, 94, 92, 115, 47, 58, 64, 93, 43, 58, 91, 94, 92, 115, 47, 64, 93, 43, 64], 'i')],
]

const restrictedExtension = compile([92, 46, 40, 63, 58, 112, 101, 109, 124, 107, 101, 121, 124, 112, 49, 50, 124, 112, 102, 120, 41, 36], 'i')

export function detections(source: string) {
  return patterns.filter(([, pattern]) => pattern.test(source)).map(([kind]) => kind)
}

type Asset = readonly [path: string, source: string | null]

function* assets(root: string, directory = ''): Generator<Asset> {
  for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
    const name = join(directory, entry.name)
    const normalized = name.split(sep).join('/')
    if (entry.name.startsWith('.') || entry.isSymbolicLink() || restrictedExtension.test(name)) {
      yield [normalized, null]
    } else if (entry.isDirectory()) yield* assets(root, name)
    else if (entry.isFile()) yield [normalized, readFileSync(join(root, name), 'utf8')]
  }
}

export function checkAssets(entries: Iterable<Asset>) {
  const files: string[] = []
  const findings: string[] = []
  for (const [name, source] of entries) {
    if (source === null) findings.push(name + ' (unexpected private or linked file)')
    else {
      if (source.trim()) files.push(name)
      for (const kind of detections(source)) findings.push(name + ' (' + kind + ')')
    }
  }
  // Never include matched contents in CI output.
  if (findings.length) throw new Error('Unexpected production assets\n' + findings.join('\n'))
  for (const required of [/^index\.html$/, /^sw\.js$/, /^assets\/index-[\w-]+\.js$/, /^assets\/index-[\w-]+\.css$/,
    /^assets\/simulation\.worker-[\w-]+\.js$/, /^assets\/experiment\.worker-[\w-]+\.js$/]) {
    assert.ok(files.some(file => required.test(file)), 'Missing production asset ' + required)
  }
  return files.length
}

export function checkBundle(root: string) {
  return checkAssets(assets(root))
}
