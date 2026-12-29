import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { root, run } from './run.mjs'

function cli(...args) {
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  const child = spawnSync(process.execPath, ['scripts/v3/verify.mjs', ...args], { cwd: root, stdio: 'ignore', env })
  assert.ifError(child.error)
  return child.status
}

test('rejects missing, blank, inherited, unknown and surplus profile arguments', () => {
  for (const args of [[], [''], [' '], ['constructor'], ['__proto__'], ['bogus'], ['unit', 'bogus']]) {
    assert.equal(cli(...args), 2)
  }
})

test('targeted requires real project tests and cannot switch off failure reporting', () => {
  for (const args of [[], [''], ['--passWithNoTests'], ['tests/missing.test.ts'],
    ['apps/web/src/worker/worker.test.ts', '--help'], ['tests/../package.json']]) {
    assert.equal(cli('targeted', ...args), 2)
  }
})

test('child exit status propagates and missing executables fail', () => {
  assert.equal(run(process.execPath, ['-e', 'process.exitCode = 37']), 37)
  assert.notEqual(run('traitverse-missing-executable', []), 0)
})

test('dispatches a real dependency-free project suite', () => {
  assert.equal(cli('components'), 0)
})

// Exercise the CLI in a fresh process without installing packages or building assets.
function dispatch(script, args, status = 0) {
  const capture = `
    import fs from 'node:fs'
    import processes from 'node:child_process'
    import { syncBuiltinESMExports } from 'node:module'
    processes.spawnSync = (program, args, { cwd, env }) => {
      console.log(JSON.stringify({ program, args, cwd, base: env.VITE_BASE_PATH }))
      return { status: ${status} }
    }
    const realRmSync = fs.rmSync
    fs.rmSync = (target, options) => {
      if (String(target).endsWith('tests/e2e/quick-start/build') ||
          String(target).endsWith('tests\\\\e2e\\\\quick-start\\\\build')) {
        console.log(JSON.stringify({ removed: String(target), options }))
        return
      }
      return realRmSync(target, options)
    }
    syncBuiltinESMExports()
  `
  // Some headless hosts disallow the sockets Node uses for piped stdio.
  const dir = mkdtempSync(join(root, 'benchmarks/v3/dispatch-'))
  const file = join(dir, 'calls.jsonl')
  const out = openSync(file, 'w')
  try {
    const child = spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(capture),
      'scripts/v3/' + script, ...args], { cwd: root, stdio: ['ignore', out, 'ignore'] })
    assert.ifError(child.error)
    const calls = readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
    return { calls, status: child.status }
  } finally {
    closeSync(out)
    rmSync(dir, { recursive: true, force: true })
  }
}

test('locked installer delegates only frozen installation at the workspace root', () => {
  const result = dispatch('install-locked.mjs', [], 37)
  assert.equal(result.status, 37)
  assert.equal(result.calls.length, 1)
  const [call] = result.calls
  assert.equal(call.cwd, root)
  assert.equal(call.program, 'pnpm')
  assert.deepEqual(call.args, ['install', '--frozen-lockfile'])
  const invalid = dispatch('install-locked.mjs', ['--no-frozen-lockfile'])
  assert.notEqual(invalid.status, 0)
  assert.deepEqual(invalid.calls, [])
})

test('baseline includes CI, both build roots, profiling and browser checks, and stops on failure', () => {
  const { calls, status } = dispatch('verify.mjs', ['baseline'])
  assert.equal(status, 0)
  const pnpm = calls.filter(call => call.program === 'pnpm')
  assert.deepEqual(pnpm.filter(call => call.args[0] === 'build').map(call => call.base),
    ['/', '/traitverse/', '/'])
  assert.deepEqual(calls.filter(call => call.args?.includes('scripts/v3/check-bundle.mjs'))
    .map(call => call.args.at(-1)), ['/', '/traitverse/'])
  for (const command of ['lint', 'typecheck', 'test', 'test:e2e']) {
    assert.ok(pnpm.some(call => call.args[0] === command), command)
  }
  for (const file of ['apps/desktop/scripts/verify-config.mjs', 'tests/acceptance/native.mjs',
    'services/gallery/test/gallery-service.test.mjs', 'benchmarks/v3/profile.mjs',
    'tests/e2e/quick-start/playwright.config.ts', 'benchmarks/v3/playwright.config.mjs']) {
    assert.ok(calls.some(call => call.args?.includes(file)), file)
  }
  const failure = dispatch('verify.mjs', ['baseline'], 37)
  assert.equal(failure.status, 37)
  assert.equal(failure.calls.length, 1)
})

test('quick-start removes its generated build directory on success and failure', () => {
  const expected = join(root, 'tests/e2e/quick-start/build')
  for (const code of [0, 37]) {
    const { calls, status } = dispatch('verify.mjs', ['quick-start'], code)
    assert.equal(status, code)
    assert.equal(calls.length, 2)
    assert.ok(calls[0].args?.includes('tests/e2e/quick-start/playwright.config.ts'))
    assert.deepEqual(calls[1], { removed: expected, options: { recursive: true, force: true } })
  }
})

test('targeted routes mixed paths to Node and Vitest without dropping tests', () => {
  const nodeTest = 'scripts/v3/verify.test.mjs'
  const project = ['tests/integration/first-course/course.test.ts', 'apps/web/src/worker/worker.test.ts']
  const { status, calls } = dispatch('verify.mjs', ['targeted', ...project, nodeTest])
  assert.equal(status, 0)
  assert.equal(calls.length, 2)
  assert.equal(calls[0].program, process.execPath)
  assert.equal(calls[0].args.at(-1), nodeTest)
  assert.equal(calls[1].program, 'pnpm')
  assert.deepEqual(calls[1].args, ['exec', 'vitest', 'run', ...project])
})
