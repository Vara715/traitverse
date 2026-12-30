import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { root, run, start } from './run.mjs'
import { usePreview } from './preview.mjs'
import { safeResultsPath } from './paths.mjs'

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

test('child exit status propagates and missing executables fail', async () => {
  assert.equal(run(process.execPath, ['-e', 'process.exitCode = 37']), 37)
  assert.notEqual(run('traitverse-missing-executable', []), 0)
  assert.equal(await start(process.execPath, ['-e', 'process.exitCode = 37']), 37)
  assert.notEqual(await start('traitverse-missing-executable', []), 0)
})

test('dispatches a real dependency-free project suite', () => {
  assert.equal(cli('components'), 0)
})

// Exercise the CLI in a fresh process without installing packages or building assets.
function dispatch(script, args, status = 0, failingArg = null) {
  const capture = `
    import { EventEmitter } from 'node:events'
    import processes from 'node:child_process'
    import { syncBuiltinESMExports } from 'node:module'
    function record(program, args, { cwd, env = process.env }, concurrent) {
      console.log(JSON.stringify({ program, args, cwd, base: env.VITE_BASE_PATH,
        browserOutput: env.V3_BROWSER_OUTPUT, browserReport: env.V3_BROWSER_REPORT, concurrent }))
      const failingArg = ${JSON.stringify(failingArg)}
      return failingArg === null || args.includes(failingArg) ? ${status} : 0
    }
    processes.spawnSync = (...args) => ({ status: record(...args, false) })
    processes.spawn = (...args) => {
      const child = new EventEmitter()
      const code = record(...args, true)
      setImmediate(() => child.emit('close', code, null))
      return child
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
    ['/traitverse/', '/'])
  assert.deepEqual(calls.filter(call => call.args?.includes('scripts/v3/check-bundle.mjs'))
    .map(call => call.args.at(-1)), ['/traitverse/', '/'])
  for (const command of ['lint', 'typecheck']) {
    assert.ok(pnpm.some(call => call.args[0] === command), command)
  }
  for (const file of ['apps/desktop/scripts/verify-config.mjs', 'tests/acceptance/native.mjs',
    'services/gallery/test/gallery-service.test.mjs', 'benchmarks/v3/profile.mjs',
    'scripts/v3/browser.config.ts', 'benchmarks/v3/playwright.config.mjs', 'scripts/v3/personality.config.mjs',
    'packages/renderer/src/capture/knowledge.spec.mjs', 'services/ai-proxy/test/server.test.mjs',
    'tests/acceptance/runs.test.ts']) {
    assert.ok(calls.some(call => call.args?.includes(file)), file)
  }
  const rootScan = calls.findLastIndex(call => call.args.includes('scripts/v3/check-bundle.mjs'))
  const vitestRuns = calls.filter(call => call.args[0] === 'exec' && call.args[1] === 'vitest' && !call.args.includes('--config'))
  assert.deepEqual(vitestRuns.map(call => call.args), [
    ['exec', 'vitest', 'run', 'tests/acceptance/runs.test.ts', '--maxWorkers=1', '--minWorkers=1'],
    ['exec', 'vitest', 'run', '--exclude', 'tests/acceptance/runs.test.ts', '--maxWorkers=2', '--minWorkers=1'],
  ])
  const browsers = calls.filter(call => call.args.includes('playwright') && call.args.includes('scripts/v3/browser.config.ts'))
  assert.deepEqual(browsers.map(call => call.args), [
    ['exec', 'playwright', 'test', '--config', 'scripts/v3/browser.config.ts', '--project=quick-start', '--workers=1'],
    ['exec', 'playwright', 'test', '--config', 'scripts/v3/browser.config.ts', '--project=smoke', '--workers=5'],
    ['exec', 'playwright', 'test', '--config', 'scripts/v3/browser.config.ts', '--project=recovery', '--workers=1'],
    ['exec', 'playwright', 'test', '--config', 'scripts/v3/browser.config.ts', '--project=web-stability', '--workers=1'],
  ])
  assert.deepEqual(browsers.map(call => [call.browserOutput, call.browserReport]), [
    [join(root, 'test-results/v3-browser/quick-start'), join(root, 'test-results/v3-browser/quick-start/report.json')],
    [join(root, 'test-results/v3-browser/smoke'), join(root, 'test-results/v3-browser/smoke/report.json')],
    [join(root, 'test-results/v3-browser/recovery'), join(root, 'test-results/v3-browser/recovery/report.json')],
    [join(root, 'test-results/v3-browser/web-stability'), join(root, 'test-results/v3-browser/web-stability/report.json')],
  ])
  assert.ok(calls.indexOf(vitestRuns[0]) < rootScan, 'runs.test.ts should overlap builds')
  assert.ok(calls.indexOf(vitestRuns[1]) > rootScan, 'offline.test.ts needs scanned root build')
  assert.ok(calls.indexOf(vitestRuns[1]) < calls.indexOf(browsers[1]), 'remaining Vitest should finish before smoke')
  assert.ok(browsers.every(call => call.concurrent && calls.indexOf(call) > rootScan))
  assert.ok(calls.every(call => call.concurrent), 'a synchronous job delays completion reporting')
  assert.deepEqual(calls.filter(call => call.args.includes('benchmarks/v3/profile.mjs'))
    .map(call => call.args.at(-1)), ['core', 'native'])
  const failure = dispatch('verify.mjs', ['baseline'], 37)
  assert.equal(failure.status, 37)
  assert.equal(failure.calls.length, 1)
})

test('baseline returns failures from each concurrent branch and restores the root after a bad scan', () => {
  for (const arg of ['typecheck', 'tests/acceptance/runs.test.ts', '--exclude', '--project=quick-start',
    '--project=smoke', '--project=recovery', '--project=web-stability', 'core', 'native', 'benchmarks/v3/playwright.config.mjs']) {
    const result = dispatch('verify.mjs', ['baseline'], 37, arg)
    assert.equal(result.status, 37, arg)
  }
  const failed = dispatch('verify.mjs', ['baseline'], 37, '/traitverse/')
  assert.equal(failed.status, 37)
  assert.deepEqual(failed.calls.filter(call => call.program === 'pnpm' && call.args[0] === 'build')
    .map(call => call.base), ['/traitverse/', '/'])
  assert.ok(!failed.calls.some(call => call.args.includes('--exclude')))
  assert.ok(!failed.calls.some(call => call.args.includes('playwright') && call.args.includes('scripts/v3/browser.config.ts')))
})

test('typecheck includes the browser config and propagates its diagnostics', () => {
  const { status, calls } = dispatch('verify.mjs', ['typecheck'], 37, 'tsc')
  assert.equal(status, 37)
  assert.deepEqual(calls[0].args, ['typecheck'])
  assert.ok(calls[1].args.includes('--strict'))
  assert.equal(calls[1].args.at(-1), 'scripts/v3/browser.config.ts')
})

for (const profile of ['soak-core', 'soak-native']) {
  test(profile + ' is opt-in and propagates simulation failures', () => {
    const { status, calls } = dispatch('verify.mjs', [profile], 37)
    assert.equal(status, 37)
    assert.equal(calls.length, 1)
    assert.ok(calls[0].args.includes('--expose-gc'))
    assert.deepEqual(calls[0].args.slice(-2), ['benchmarks/v3/profile.mjs', profile])
  })
}

test('standalone E2E uses CI, Quick Start isolates live output, and render writes to test-results', () => {
  assert.deepEqual(dispatch('verify.mjs', ['e2e']).calls.map(call => call.args), [['test:e2e']])
  for (const code of [0, 37]) {
    const { calls, status } = dispatch('verify.mjs', ['quick-start'], code, '--project=quick-start')
    assert.equal(status, code)
    assert.deepEqual(calls.map(call => call.args), [['build'], ['exec', 'playwright', 'test',
      '--config', 'scripts/v3/browser.config.ts', '--project=quick-start', '--workers=1']])
    assert.equal(calls[1].browserOutput, join(root, 'test-results/v3-browser/quick-start'))
    assert.equal(calls[1].browserReport, join(root, 'test-results/v3-browser/quick-start/report.json'))
  }
  const render = dispatch('verify.mjs', ['render'])
  assert.equal(render.status, 0)
  assert.equal(render.calls[1].args.at(-1), 'test-results/v3-render')
})

test('unit, ci and targeted offline tests prepare a scanned root build without duplicating ci builds', () => {
  const unit = dispatch('verify.mjs', ['unit'])
  assert.equal(unit.status, 0)
  assert.deepEqual(unit.calls.map(call => call.args), [
    ['build'],
    ['--experimental-strip-types', 'scripts/v3/check-bundle.mjs', '/'],
    ['test'],
  ])
  assert.equal(unit.calls[0].base, '/')
  const unitFail = dispatch('verify.mjs', ['unit'], 37, 'build')
  assert.equal(unitFail.status, 37)
  assert.equal(unitFail.calls.length, 1)

  const ci = dispatch('verify.mjs', ['ci'])
  assert.equal(ci.status, 0)
  const ciBuilds = ci.calls.filter(call => call.program === 'pnpm' && call.args[0] === 'build')
  assert.deepEqual(ciBuilds.map(call => call.base), ['/', '/traitverse/', '/'])
  assert.ok(ci.calls.indexOf(ciBuilds[0]) < ci.calls.findIndex(call => call.args[0] === 'test'))

  const offline = 'apps/web/src/offline/offline.test.ts'
  const targetedOffline = dispatch('verify.mjs', ['targeted', offline])
  assert.equal(targetedOffline.status, 0)
  assert.deepEqual(targetedOffline.calls.map(call => call.args), [
    ['build'],
    ['--experimental-strip-types', 'scripts/v3/check-bundle.mjs', '/'],
    ['exec', 'vitest', 'run', offline],
  ])
  assert.equal(targetedOffline.calls[0].base, '/')
  const targetedOfflineFail = dispatch('verify.mjs', ['targeted', offline], 37, 'scripts/v3/check-bundle.mjs')
  assert.equal(targetedOfflineFail.status, 37)
  assert.equal(targetedOfflineFail.calls.length, 2)

  const targetedOther = dispatch('verify.mjs', ['targeted', 'apps/web/src/worker/worker.test.ts'])
  assert.equal(targetedOther.status, 0)
  assert.deepEqual(targetedOther.calls.map(call => call.args), [
    ['exec', 'vitest', 'run', 'apps/web/src/worker/worker.test.ts'],
  ])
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
  const failed = dispatch('verify.mjs', ['targeted', ...project, nodeTest], 37, nodeTest)
  assert.equal(failed.status, 37)
  assert.equal(failed.calls.length, 1)
})

test('preview exposes the checked origin only and closes on stale content or teardown', async t => {
  const previous = process.env.PLAYWRIGHT_TEST_BASE_URL
  const origin = 'http://127.0.0.1:39218'
  const server = { httpServer: { address: () => ({ port: 39218 }) }, close: t.mock.fn() }
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, origin)
    return new Response('built HTML')
  })
  await assert.rejects(usePreview(server, 'stale HTML'), /scanned root build/)
  assert.equal(server.close.mock.callCount(), 1)
  assert.equal(process.env.PLAYWRIGHT_TEST_BASE_URL, previous)
  const teardown = await usePreview(server, 'built HTML')
  assert.equal(process.env.PLAYWRIGHT_TEST_BASE_URL, origin)
  await teardown()
  assert.equal(server.close.mock.callCount(), 2)
  assert.equal(process.env.PLAYWRIGHT_TEST_BASE_URL, previous)
})

test('safeResultsPath restricts browser output and report overrides to test-results/', () => {
  for (const unsafe of ['.', 'test-results', 'test-results-evil', '../outside', '/tmp/traitverse-unsafe', 'benchmarks/v3/browser-results']) {
    assert.throws(() => safeResultsPath(root, unsafe, 'V3_BROWSER_OUTPUT'), /test-results\//, unsafe)
    assert.throws(() => safeResultsPath(root, unsafe, 'V3_BROWSER_REPORT'), /test-results\//, unsafe)
  }
  assert.equal(
    safeResultsPath(root, 'test-results/v3-browser/custom', 'V3_BROWSER_OUTPUT'),
    join(root, 'test-results/v3-browser/custom'),
  )
  assert.equal(
    safeResultsPath(root, 'test-results/v3-browser/custom/report.json', 'V3_BROWSER_REPORT'),
    join(root, 'test-results/v3-browser/custom/report.json'),
  )
})

test('capacity fails if Vitest skips every test and passes when at least one matching test runs', () => {
  function runCapacityWithReport(payload) {
    const capture = `
      import { EventEmitter } from 'node:events'
      import { writeFileSync } from 'node:fs'
      import processes from 'node:child_process'
      import { syncBuiltinESMExports } from 'node:module'
      processes.spawn = (_program, args) => {
        const outArg = args.find(arg => arg.startsWith('--outputFile='))
        if (outArg && ${JSON.stringify(payload !== null)}) {
          writeFileSync(outArg.slice('--outputFile='.length), ${JSON.stringify(JSON.stringify(payload))})
        }
        const child = new EventEmitter()
        setImmediate(() => child.emit('close', 0, null))
        return child
      }
      syncBuiltinESMExports()
    `
    const child = spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(capture),
      'scripts/v3/verify.mjs', 'capacity'], { cwd: root, stdio: 'ignore' })
    assert.ifError(child.error)
    return child.status
  }
  assert.notEqual(runCapacityWithReport(null), 0, 'missing JSON report must fail')
  assert.notEqual(runCapacityWithReport({ numPassedTests: 0, numFailedTests: 0 }), 0, 'empty selection must fail')
  assert.notEqual(runCapacityWithReport({ numPassedTests: 1, numFailedTests: 1 }), 0, 'failed test must fail')
  assert.equal(runCapacityWithReport({ numPassedTests: 1, numFailedTests: 0 }), 0, 'executed passing test must pass')
})
