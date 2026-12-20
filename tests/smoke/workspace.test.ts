import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const fromWeb = createRequire(new URL('../../apps/web/package.json', import.meta.url))

it.each(['content', 'core', 'renderer', 'schema'])('web resolves the local %s package', name => {
  const manifest = fromWeb.resolve(`@traitverse/${name}/package.json`)
  expect(manifest).toBe(fileURLToPath(new URL(`../../packages/${name}/package.json`, import.meta.url)))
})

it.each([
  ['renderer', 'phaser'],
  ['schema', 'zod'],
])('%s resolves its runtime dependency %s', (owner, dependency) => {
  const fromOwner = createRequire(fromWeb.resolve(`@traitverse/${owner}/package.json`))
  expect(fromOwner.resolve(dependency)).toBeTruthy()
})
