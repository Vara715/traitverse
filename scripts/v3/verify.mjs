import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { root, run, start } from './run.mjs'
import { safeResultsPath } from './paths.mjs'

const node = (...args) => start(process.execPath, args)
const pnpm = (...args) => start('pnpm', args)
const vitest = (...args) => pnpm('exec', 'vitest', 'run', ...args)
const runsTest = 'tests/acceptance/runs.test.ts'
const offlineTest = 'apps/web/src/offline/offline.test.ts'
const browserRoot = join(root, 'test-results/v3-browser')
const defaultBrowserReport = join(browserRoot, 'report.json')
const series = (...steps) => async () => {
  for (const step of steps) {
    const code = await step()
    if (code !== 0) return code
  }
  return 0
}
const isolation = process.allowedNodeEnvironmentFlags.has('--test-isolation')
  ? '--test-isolation=none' : '--experimental-test-isolation=none'
const native = (...paths) => node('--experimental-strip-types', '--test', isolation,
  '--test-reporter=spec', ...paths)
function serviceFiles(name) {
  const files = readdirSync(join(root, 'services', name, 'test')).sort().filter(file => file.endsWith('.test.mjs'))
  if (!files.length) throw Error('No service tests for ' + name)
  return files.map(file => 'services/' + name + '/test/' + file)
}
const browserArgs = ['exec', 'playwright', 'test', '--config', 'scripts/v3/browser.config.ts']
// Surface the first error even when Playwright failed during global setup.
function browserFailure(since, reportPath = defaultBrowserReport) {
  console.error('Browser verification failed. Playwright report:', reportPath)
  try {
    if (statSync(reportPath).mtimeMs < since) return
    const report = JSON.parse(readFileSync(reportPath, 'utf8'))
    const suites = [...report.suites]
    let error = report.errors[0]
    while (!error && suites.length) {
      const suite = suites.shift()
      suites.push(...(suite.suites ?? []))
      error = suite.specs.flatMap(spec => spec.tests.flatMap(test => test.results)).find(r => r.error)?.error
    }
    if (error) console.error((error.message ?? error.stack ?? '').slice(0, 600))
  } catch (error) {
    console.error('No readable browser report:', error.message)
  }
}
function browserProject(project, workers) {
  const dir = join(browserRoot, project)
  const report = join(dir, 'report.json')
  return async () => {
    const since = Date.now()
    const code = await start('pnpm', [...browserArgs, '--project=' + project, '--workers=' + workers], {
      V3_BROWSER_OUTPUT: dir, V3_BROWSER_REPORT: report,
    })
    if (code) browserFailure(since, report)
    return code
  }
}
const profile = mode => async () => {
  const dir = mkdtempSync(join(root, 'benchmarks/v3/storage-'))
  try {
    return await node('--experimental-strip-types', '--expose-gc', '--experimental-webstorage',
      '--localstorage-file=' + join(dir, 'sample.db'), 'benchmarks/v3/profile.mjs', mode)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
function build(base = '/') {
  console.error('VITE_BASE_PATH=' + base)
  return start('pnpm', ['build'], { VITE_BASE_PATH: base })
}
const scan = (base = '/') => node('--experimental-strip-types', 'scripts/v3/check-bundle.mjs', base)
const buildRoot = series(build, scan)
const unitTest = () => pnpm('test')

async function subpath() {
  const base = '/traitverse/'
  const code = await build(base) || await scan(base)
  const restored = await build()
  return code || restored
}

function rust() {
  const dir = mkdtempSync(join(root, 'benchmarks/v3/security-'))
  const binary = join(dir, process.platform === 'win32' ? 'security.exe' : 'security')
  try {
    return run('rustc', ['--edition', '2021', '-D', 'warnings', '--test',
      'apps/desktop/src-tauri/src/security.rs', '-o', binary], { TMPDIR: dir }) ||
      run(binary, [], { TMPDIR: dir })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const checks = {
  lint: () => pnpm('lint'),
  typecheck: series(() => pnpm('typecheck'), () => pnpm('exec', 'tsc', '--noEmit', '--skipLibCheck',
    '--strict', '--exactOptionalPropertyTypes', '--target', 'ES2022', '--module', 'ESNext',
    '--moduleResolution', 'Bundler', 'scripts/v3/browser.config.ts')),
  unit: series(buildRoot, unitTest),
  integration: () => vitest('tests/acceptance', 'tests/integration', '--maxWorkers=1', '--minWorkers=1'),
  personality: () => vitest('--config', 'scripts/v3/personality.config.mjs'),
  'phase-c': () => vitest('tests/v3/environment', 'tests/v3/social', 'tests/v3/intelligence',
    'tests/v3/contracts', 'packages/core/src/replay', 'packages/core/src/simulation', '--maxWorkers=1', '--minWorkers=1'),
  intelligence: () => vitest('tests/v3/intelligence', 'tests/v3/luck', 'tests/v3/internal-states',
    'tests/v3/personality', 'tests/v3/learning', 'tests/v3/contracts', '--maxWorkers=1', '--minWorkers=1'),
  'contracts-native': () => native('tests/v3/contracts/native.spec.mjs'),
  contracts: series(() => native('tests/v3/contracts/native.spec.mjs'),
    () => vitest('tests/v3/contracts', 'packages/schema/src/contracts.test.ts', 'packages/core/src/simulation/core.test.ts',
      'packages/core/src/replay/replay.test.ts', 'tests/integration/first-course/course.test.ts', '--maxWorkers=1', '--minWorkers=1')),
  native: () => native('tests/core/primitives.spec.mjs', 'tests/acceptance/native.mjs'),
  components: () => native('apps/web/src/results/story.spec.mjs', 'apps/web/src/setup/allocation.spec.mjs',
    'apps/web/src/setup/conceptBuilder.spec.mjs', 'packages/core/src/decision/adaptation.spec.mjs',
    'packages/renderer/src/capture/knowledge.spec.mjs', 'tests/v3/web-stability/checks.spec.mjs'),
  services: () => node('--test', ...serviceFiles('ai-proxy'), ...serviceFiles('gallery')),
  desktop: () => node('--test', 'apps/desktop/scripts/verify-config.mjs'),
  rust,
  cargo: () => run('cargo', ['test', '--manifest-path', 'apps/desktop/src-tauri/Cargo.toml', '--lib']),
  build: buildRoot,
  subpath,
  e2e: () => pnpm('test:e2e'),
  'quick-start': series(build, browserProject('quick-start', 1)),
  capacity: async () => {
    const dir = mkdtempSync(join(root, 'benchmarks/v3/capacity-'))
    const reportPath = join(dir, 'report.json')
    try {
      const code = await vitest('tests/acceptance/runs.test.ts', '-t', 'ten-agent core capacity',
        '--maxWorkers=1', '--minWorkers=1', '--reporter=default', '--reporter=json', '--outputFile=' + reportPath)
      if (code !== 0) return code
      let report
      try {
        report = JSON.parse(readFileSync(reportPath, 'utf8'))
      } catch (error) {
        console.error('Capacity check produced no readable Vitest JSON report:', error.message)
        return 1
      }
      const passed = Number(report.numPassedTests ?? 0)
      const failed = Number(report.numFailedTests ?? 0)
      if (!Number.isInteger(passed) || passed < 1 || failed !== 0) {
        console.error(`Capacity check expected >=1 executed passing test, got passed=${passed}, failed=${failed}`)
        return 1
      }
      return 0
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
  render: series(build, () => pnpm('exec', 'playwright', 'test', '--config',
    'tests/e2e/benchmark/playwright.config.ts', '--workers=1', '--output', 'test-results/v3-render')),
  persistence: () => pnpm('exec', 'playwright', 'test', '--config', 'benchmarks/v3/playwright.config.mjs'),
  'bench-native': profile('native'),
  'bench-core': profile('core'),
  'soak-core': profile('soak-core'),
  'soak-native': profile('soak-native'),
  licenses: () => pnpm('licenses', 'list'),
  tooling: () => native('scripts/v3/verify.test.mjs'),
  evidence: () => native('scripts/v3/evidence.test.mjs'),
}
checks.static = series(checks.lint, checks.typecheck)
checks.ci = series(checks.static, buildRoot, unitTest, checks.desktop, checks.services, checks.native, subpath)
checks.browser = series(buildRoot, async () => {
  const since = Date.now()
  const code = await pnpm(...browserArgs)
  if (code) {
    const reportPath = process.env.V3_BROWSER_REPORT
      ? resolve(process.env.V3_BROWSER_REPORT)
      : process.env.V3_BROWSER_OUTPUT
        ? join(resolve(process.env.V3_BROWSER_OUTPUT), 'report.json')
        : defaultBrowserReport
    browserFailure(since, safeResultsPath(root, reportPath, 'Playwright report'))
  }
  return code
})
checks.benchmark = series(checks.capacity, checks['bench-core'], checks['bench-native'], checks.persistence, checks.render)
// Both offline.test.ts and Chromium read apps/web/dist. Start runs.test.ts
// (which does not read dist) and independent checks alongside the subpath and
// root builds. Once the restored root build passes scanning, run the remaining
// Vitest files alongside single-worker quick-start, then run multi-worker
// smoke so 5s Vitest deadlines never compete with 7 browser/worker processes.
checks.baseline = series(checks.lint, checks.tooling, checks.desktop, checks.services,
  async () => {
    const codes = await Promise.all([
      vitest(runsTest, '--maxWorkers=1', '--minWorkers=1'),
      series(
        async () => await subpath() || await scan(),
        async () => {
          const midCodes = await Promise.all([
            vitest('--exclude', runsTest, '--maxWorkers=2', '--minWorkers=1'),
            browserProject('quick-start', 1)(),
          ])
          return midCodes.find(code => code !== 0) ?? 0
        },
        browserProject('smoke', 5),
        browserProject('recovery', 1),
        browserProject('web-stability', 1),
      )(),
      series(checks.persistence, checks.typecheck, checks.personality, checks.native,
        checks.components, checks['bench-core'], checks['bench-native'])(),
    ])
    return codes.find(code => code !== 0) ?? 0
  })
checks.full = series(checks.baseline, checks.licenses, checks.capacity, checks.render)

const [name, ...files] = process.argv.slice(2)
if (name === 'targeted' && files.length && files.every(file =>
  /^(?:(?:tests\/|(?:apps|packages)\/[\w-]+\/src\/)(?:[\w-]+\/)*[\w.-]+\.test\.ts|scripts\/v3\/[\w.-]+\.test\.mjs)$/.test(file)
  && statSync(join(root, file), { throwIfNoEntry: false })?.isFile())) {
  const tools = files.filter(file => file.endsWith('.mjs'))
  const project = files.filter(file => file.endsWith('.ts'))
  const needsRootBuild = project.includes(offlineTest)
  process.exitCode = (tools.length && await native(...tools))
    || (needsRootBuild && await buildRoot())
    || (project.length && await vitest(...project))
} else if (!files.length && Object.hasOwn(checks, name)) {
  process.exitCode = await checks[name]()
} else {
  console.error('Usage: node scripts/v3/verify.mjs <' + Object.keys(checks).join('|') + '|targeted <test-files...>>')
  process.exitCode = 2
}
