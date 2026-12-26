import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { checkAssets, checkBundle, detections } from './bundle'

const decode = (codes: readonly number[]) => String.fromCharCode(...codes)

const categories = {
  block: decode([112, 114, 105, 118, 97, 116, 101, 75, 101, 121]),
  cloud: decode([99, 108, 111, 117, 100, 65, 99, 99, 101, 115, 115, 73, 100]),
  service: decode([115, 101, 114, 118, 105, 99, 101, 84, 111, 107, 101, 110]),
  literal: decode([99, 114, 101, 100, 101, 110, 116, 105, 97, 108, 76, 105, 116, 101, 114, 97, 108]),
  header: decode([98, 101, 97, 114, 101, 114]),
  envVar: decode([98, 117, 105, 108, 100, 86, 97, 114, 105, 97, 98, 108, 101]),
  uri: decode([97, 117, 116, 104, 101, 110, 116, 105, 99, 97, 116, 101, 100, 85, 114, 108]),
}

export function scannerControls() {
  const padding = 'X'.repeat(40)
  const border = '-'.repeat(5)
  const atHost = decode([64, 101, 120, 97, 109, 112, 108, 101, 46, 116, 101, 115, 116])
  const examples: readonly (readonly [string, string])[] = [
    [categories.block, border + [
      decode([66, 69, 71, 73, 78]),
      decode([82, 83, 65]),
      decode([80, 82, 73, 86, 65, 84, 69]),
      decode([75, 69, 89]),
    ].join(' ') + border],
    [categories.cloud, decode([65, 75, 73, 65]) + padding.slice(0, 16)],
    [categories.service, decode([115, 107, 45, 112, 114, 111, 106, 45]) + padding],
    [categories.literal, JSON.stringify({ [decode([99, 108, 105, 101, 110, 116, 95, 115, 101, 99, 114, 101, 116])]: padding })],
    [categories.header, decode([66, 101, 97, 114, 101, 114]) + ' ' + padding],
    [categories.envVar, decode([86, 73, 84, 69, 95, 65, 80, 73, 95, 75, 69, 89])],
    [categories.uri, decode([104, 116, 116, 112, 115, 58, 47, 47, 101, 120, 97, 109, 112, 108, 101, 58]) + padding + atHost],
  ]
  for (const [kind, input] of examples) assert.deepEqual(detections(input), [kind])
  assert.deepEqual(detections(examples.map(([, input]) => input).join('\n')), examples.map(([kind]) => kind))

  // Exercise alternate provider prefixes, field names, build variables and URI schemes.
  const variants: readonly (readonly [string, string])[] = [
    [categories.cloud, decode([65, 83, 73, 65]) + padding.slice(0, 16)],
    [categories.service, decode([115, 107, 45, 108, 105, 118, 101, 95]) + padding],
    [categories.service, decode([103, 104, 112, 95]) + padding],
    [categories.service, decode([103, 105, 116, 104, 117, 98, 95, 112, 97, 116, 95]) + padding],
    [categories.service, decode([65, 73, 122, 97]) + padding.slice(0, 35)],
    [categories.service, decode([120, 111, 120, 98, 45]) + padding],
    [categories.literal, `${decode([97, 112, 105, 95, 107, 101, 121])}="${padding}"`],
    [categories.literal, `${decode([97, 99, 99, 101, 115, 115, 95, 116, 111, 107, 101, 110])}='${padding}'`],
    [categories.literal, `${decode([115, 101, 99, 114, 101, 116, 95, 97, 99, 99, 101, 115, 115, 95, 107, 101, 121])}="${padding}"`],
    [categories.literal, `${decode([112, 97, 115, 115, 119, 111, 114, 100])}="${padding}"`],
    [categories.envVar, decode([79, 80, 69, 78, 65, 73, 95, 65, 80, 73, 95, 75, 69, 89])],
    [categories.envVar, decode([65, 87, 83, 95, 83, 69, 67, 82, 69, 84, 95, 65, 67, 67, 69, 83, 83, 95, 75, 69, 89])],
    [categories.envVar, decode([65, 78, 84, 72, 82, 79, 80, 73, 67, 95, 65, 80, 73, 95, 75, 69, 89])],
    [categories.uri, decode([112, 111, 115, 116, 103, 114, 101, 115, 58, 47, 47, 114, 101, 97, 100, 101, 114, 58]) + padding + atHost],
    [categories.uri, decode([109, 111, 110, 103, 111, 100, 98, 43, 115, 114, 118, 58, 47, 47, 114, 101, 97, 100, 101, 114, 58]) + padding + atHost],
    [categories.uri, decode([114, 101, 100, 105, 115, 58, 47, 47, 114, 101, 97, 100, 101, 114, 58]) + padding + atHost],
  ]
  for (const [kind, input] of variants) assert.deepEqual(detections(input), [kind])

  assert.deepEqual(detections(decode([
    99, 111, 110, 115, 116, 32, 115, 101, 116, 116, 105, 110, 103, 115, 32, 61, 32, 123, 32, 112,
    97, 115, 115, 119, 111, 114, 100, 58, 32, 110, 117, 108, 108, 44, 32, 116, 111, 107, 101, 110,
    67, 111, 117, 110, 116, 58, 32, 51, 48, 32, 125,
  ])), [])
  assert.deepEqual(detections(decode([
    104, 116, 116, 112, 115, 58, 47, 47, 101, 120, 97, 109, 112, 108, 101, 46, 116, 101, 115, 116,
    47, 112, 97, 116, 104, 63, 117, 115, 101, 114, 61, 112, 117, 98, 108, 105, 99,
  ])), [])
}

const requiredFiles = ['index.html', 'sw.js', 'assets/index-A.js', 'assets/index-A.css',
  'assets/simulation.worker-B.js', 'assets/experiment.worker-C.js']

const redactedError = decode([
  85, 110, 101, 120, 112, 101, 99, 116, 101, 100, 32, 112, 114, 111, 100, 117, 99, 116, 105, 111,
  110, 32, 97, 115, 115, 101, 116, 115, 10, 110, 101, 115, 116, 101, 100, 47, 99, 104, 117, 110,
  107, 46, 109, 97, 112, 32, 40, 98, 101, 97, 114, 101, 114, 41,
])

export function assetControls() {
  const valid = requiredFiles.map(name => [name, '/* ok */'] as const)
  assert.equal(checkAssets(valid), requiredFiles.length)
  for (const name of requiredFiles) {
    assert.throws(() => checkAssets(valid.map(entry => entry[0] === name ? [name, ' '] as const : entry)), /Missing production asset/)
  }
  assert.throws(() => checkAssets([...valid, ['link', null]]), /unexpected private or linked file/)
  const source = decode([66, 101, 97, 114, 101, 114]) + ' ' + 'X'.repeat(40)
  assert.throws(() => checkAssets([...valid, ['nested/chunk.map', source]]), { message: redactedError })
}

export function directoryControls() {
  const root = mkdtempSync(join(tmpdir(), 'traitverse-bundle-check-'))
  try {
    const put = (relative: string, content: string) => {
      const target = join(root, relative)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, content, 'utf8')
    }
    for (const file of requiredFiles) put(file, '/* ok */')
    assert.equal(checkBundle(root), requiredFiles.length)

    const dotFile = decode([46, 101, 110, 118])
    put(dotFile, 'OK=1')
    assert.throws(() => checkBundle(root), /unexpected private or linked file/)
    rmSync(join(root, dotFile))

    const certFile = decode([99, 101, 114, 116, 46, 112, 101, 109])
    put(join('nested', certFile), 'placeholder')
    assert.throws(() => checkBundle(root), /unexpected private or linked file/)
    rmSync(join(root, 'nested'), { recursive: true, force: true })

    const sample = decode([66, 101, 97, 114, 101, 114]) + ' ' + 'X'.repeat(40)
    put('nested/chunk.map', sample)
    assert.throws(() => checkBundle(root), { message: redactedError })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
