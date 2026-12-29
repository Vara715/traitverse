import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { root, run } from './run.mjs'

const node = (...args) => run(process.execPath, args)
const pnpm = (...args) => run('pnpm', args)
const vitest = (...args) => pnpm('exec', 'vitest', 'run', ...args)
const series = (...steps) => () => {
  for (const step of steps) {
    const code = step()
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
const browser = project => () => pnpm('exec', 'playwright', 'test', '--config',
  'tests/e2e/' + project + '/playwright.config.ts', '--workers=1')
const profile = mode => () => {
  const dir = mkdtempSync(join(root, 'benchmarks/v3/storage-'))
  try {
    return node('--experimental-strip-types', '--expose-gc', '--experimental-webstorage',
      '--localstorage-file=' + join(dir, 'sample.db'), 'benchmarks/v3/profile.mjs', mode)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
function build(base = '/') {
  console.error('VITE_BASE_PATH=' + base)
  return run('pnpm', ['build'], { VITE_BASE_PATH: base })
}
const scan = (base = '/') => node('--experimental-strip-types', 'scripts/v3/check-bundle.mjs', base)

function quickStart() {
  const buildDir = join(root, 'tests/e2e/quick-start/build')
  try {
    return browser('quick-start')()
  } finally {
    rmSync(buildDir, { recursive: true, force: true })
  }
}

function subpath() {
  const base = '/traitverse/'
  const code = build(base) || scan(base)
  const restored = build()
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
  typecheck: () => pnpm('typecheck'),
  unit: () => pnpm('test'),
  integration: () => vitest('tests/acceptance', 'tests/integration', '--maxWorkers=1', '--minWorkers=1'),
  personality: () => vitest('--config', 'scripts/v3/personality.config.mjs'),
  native: () => native('tests/core/primitives.spec.mjs', 'tests/acceptance/native.mjs'),
  components: () => native('apps/web/src/results/story.spec.mjs', 'apps/web/src/setup/allocation.spec.mjs',
    'apps/web/src/setup/conceptBuilder.spec.mjs', 'packages/core/src/decision/adaptation.spec.mjs',
    'packages/renderer/src/capture/knowledge.spec.mjs'),
  services: () => node('--test', ...serviceFiles('ai-proxy'), ...serviceFiles('gallery')),
  desktop: () => node('--test', 'apps/desktop/scripts/verify-config.mjs'),
  rust,
  cargo: () => run('cargo', ['test', '--manifest-path', 'apps/desktop/src-tauri/Cargo.toml', '--lib']),
  build: series(build, scan),
  subpath,
  e2e: () => pnpm('test:e2e'),
  'quick-start': quickStart,
  capacity: () => vitest('tests/acceptance/runs.test.ts', '-t', 'ten-agent core capacity', '--maxWorkers=1', '--minWorkers=1'),
  render: series(build, browser('benchmark')),
  persistence: () => pnpm('exec', 'playwright', 'test', '--config', 'benchmarks/v3/playwright.config.mjs'),
  'bench-native': profile('native'),
  'bench-core': profile('core'),
  licenses: () => pnpm('licenses', 'list'),
  tooling: () => native('scripts/v3/verify.test.mjs'),
}
checks.static = series(checks.lint, checks.typecheck)
checks.ci = series(checks.static, checks.build, checks.unit, checks.desktop, checks.services, checks.native, subpath)
checks.browser = series(checks.e2e, checks['quick-start'])
checks.benchmark = series(checks.capacity, checks['bench-core'], checks['bench-native'], checks.persistence, checks.render)
// Keep the hardware-dependent FPS gate independently reproducible.
checks.baseline = series(checks.tooling, checks.ci, checks.components, checks.personality,
  checks['bench-core'], checks['bench-native'], checks.browser, checks.persistence)
checks.full = series(checks.baseline, checks.licenses, checks.capacity, checks.render)

const [name, ...files] = process.argv.slice(2)
if (name === 'targeted' && files.length && files.every(file =>
  /^(?:(?:tests\/|(?:apps|packages)\/[\w-]+\/src\/)(?:[\w-]+\/)*[\w.-]+\.test\.ts|scripts\/v3\/[\w.-]+\.test\.mjs)$/.test(file)
  && statSync(join(root, file), { throwIfNoEntry: false })?.isFile())) {
  const tools = files.filter(file => file.endsWith('.mjs'))
  const project = files.filter(file => file.endsWith('.ts'))
  process.exitCode = (tools.length && native(...tools)) || (project.length && vitest(...project))
} else if (!files.length && Object.hasOwn(checks, name)) {
  process.exitCode = checks[name]()
} else {
  console.error('Usage: node scripts/v3/verify.mjs <' + Object.keys(checks).join('|') + '|targeted <test-files...>>')
  process.exitCode = 2
}
