import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, lstatSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const desktopDir = resolve(scriptDir, '..')
const tauriDir = join(desktopDir, 'src-tauri')
const repoRoot = resolve(desktopDir, '..', '..')

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function walkFiles(dir, prefix = '') {
  const results = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    const full = join(dir, entry.name)
    const stat = lstatSync(full)
    results.push({ rel, full, stat })
    if (stat.isDirectory() && entry.name !== 'target' && entry.name !== 'gen') {
      results.push(...walkFiles(full, rel))
    }
  }
  return results
}

test('desktop workspace is in the frozen lockfile and needs no JS runtime dependency', () => {
  const manifest = readJson(join(desktopDir, 'package.json'))
  assert.equal(manifest.name, '@traitverse/desktop')
  assert.equal(manifest.private, true)
  assert.deepEqual(manifest.dependencies ?? {}, {})
  assert.match(readFileSync(join(repoRoot, 'pnpm-lock.yaml'), 'utf8'), /^  apps\/desktop: \{\}$/m)
})

test('tauri.conf.json wraps shared apps/web/dist with strict security settings', () => {
  const conf = readJson(join(tauriDir, 'tauri.conf.json'))
  assert.equal(conf.$schema, 'https://schema.tauri.app/config/2')
  assert.equal(conf.productName, 'Traitverse')
  assert.equal(conf.identifier, 'org.traitverse.desktop')
  assert.equal(resolve(tauriDir, conf.build.frontendDist), join(repoRoot, 'apps', 'web', 'dist'))
  assert.equal(resolve(tauriDir, conf.build.beforeBuildCommand.cwd), repoRoot)
  assert.equal(conf.build.beforeBuildCommand.script, 'pnpm build')

  assert.equal(conf.app.withGlobalTauri, false)
  assert.deepEqual(conf.app.security.capabilities, ['default'])
  assert.equal(conf.app.security.assetProtocol.enable, false)
  assert.deepEqual(conf.app.security.assetProtocol.scope, [])
  assert.deepEqual(conf.app.security.dangerousDisableAssetCspModification, ['style-src'])

  assert.equal(conf.app.windows.length, 1)
  assert.equal(conf.app.windows[0].label, 'main')
  assert.equal(conf.app.windows[0].useHttpsScheme, true)
  assert.equal(conf.app.windows[0].create, false)

  const csp = conf.app.security.csp
  assert.equal(csp['default-src'], "'self'")
  assert.equal(csp['script-src'], "'self'")
  assert.equal(csp['worker-src'], "'self'")
  assert.equal(csp['child-src'], "'self'")
  assert.equal(csp['media-src'], 'blob:')
  assert.equal(conf.app.security.devCsp['media-src'], 'blob:')
  assert.equal(csp['object-src'], "'none'")
  assert.equal(csp['frame-src'], "'none'")
  assert.equal(csp['frame-ancestors'], "'none'")
  assert.equal(csp['base-uri'], "'none'")
  assert.equal(csp['form-action'], "'none'")
  assert.equal(csp['connect-src'], "'self' ipc: http://ipc.localhost")
  assert.equal(csp['style-src'], "'self' 'unsafe-inline'")
  assert.equal(csp['img-src'], "'self' data:")

  for (const [directive, value] of Object.entries(csp)) {
    assert.ok(!value.includes('*'), `CSP ${directive} must not use wildcards`)
    assert.ok(!value.includes("'unsafe-eval'"), `CSP ${directive} must not allow unsafe-eval`)
    assert.ok(!value.includes('https://'), `CSP ${directive} must not allow remote HTTPS origins`)
    if (directive !== 'connect-src') {
      assert.ok(!value.includes('http://'), `CSP ${directive} must not allow HTTP origins`)
    }
    if (directive !== 'style-src') {
      assert.ok(!value.includes("'unsafe-inline'"), `CSP ${directive} must not allow unsafe-inline`)
    }
  }
})

test('capabilities/default.json grants minimal local-only permissions with zero remote access', () => {
  const cap = readJson(join(tauriDir, 'capabilities', 'default.json'))
  assert.equal(cap.identifier, 'default')
  assert.equal(cap.local, true)
  assert.deepEqual(cap.windows, ['main'])
  assert.deepEqual(cap.permissions, [])
  assert.equal('remote' in cap, false, 'remote IPC origins must not be configured')
})

test('platform configs keep signing credentials outside default builds', () => {
  const linux = readJson(join(tauriDir, 'tauri.linux.conf.json'))
  const windows = readJson(join(tauriDir, 'tauri.windows.conf.json'))
  const macos = readJson(join(tauriDir, 'tauri.macos.conf.json'))
  const ci = readJson(join(tauriDir, 'tauri.ci.conf.json'))

  assert.deepEqual(linux.bundle.targets, ['deb', 'appimage'])
  assert.deepEqual(windows.bundle.targets, ['nsis'])
  assert.equal(windows.bundle.windows.certificateThumbprint ?? null, null)
  assert.deepEqual(macos.bundle.targets, ['dmg', 'app'])
  assert.equal(macos.bundle.macOS.signingIdentity, '-')
  assert.equal(ci.build.beforeBuildCommand, '')
})

test('bundle icons exist with valid magic bytes and no dotfiles or symlinks exist under apps/desktop', () => {
  const conf = readJson(join(tauriDir, 'tauri.conf.json'))
  const expectedMagic = {
    '.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    '.ico': Buffer.from([0x00, 0x00, 0x01, 0x00]),
    '.icns': Buffer.from('icns', 'ascii'),
  }
  for (const iconRel of conf.bundle.icon) {
    const iconPath = join(tauriDir, iconRel)
    assert.ok(existsSync(iconPath), `Missing icon: ${iconRel}`)
    const buf = readFileSync(iconPath)
    const ext = Object.keys(expectedMagic).find((key) => iconRel.endsWith(key))
    assert.ok(ext, `Unsupported icon extension: ${iconRel}`)
    assert.ok(
      buf.subarray(0, expectedMagic[ext].length).equals(expectedMagic[ext]),
      `Invalid magic bytes in ${iconRel}`,
    )
  }

  for (const entry of walkFiles(desktopDir)) {
    const base = entry.rel.split('/').pop()
    assert.ok(!base.startsWith('.'), `Unexpected dotfile in apps/desktop: ${entry.rel}`)
    assert.ok(!entry.stat.isSymbolicLink(), `Unexpected symlink in apps/desktop: ${entry.rel}`)
    assert.ok(!/\.(pem|key|p12|pfx|cer|crt)$/i.test(entry.rel), `Unexpected key/cert file: ${entry.rel}`)
  }
})

test('desktop.yml builds Linux, Windows, and macOS artifacts without write permissions or signing secrets', () => {
  const workflowPath = join(repoRoot, '.github', 'workflows', 'desktop.yml')
  const yaml = readFileSync(workflowPath, 'utf8')
  assert.match(yaml, /^permissions:\s*\n\s+contents:\s*read\b/m)
  assert.ok(!yaml.includes('contents: write'), 'desktop workflow must not request contents: write')
  for (const runner of ['ubuntu-24.04', 'windows-latest', 'macos-15', 'macos-15-intel']) {
    assert.ok(yaml.includes(runner), `Missing runner ${runner} in desktop.yml`)
  }
  for (const forbidden of [
    'APPLE_CERTIFICATE',
    'APPLE_PASSWORD',
    'APPLE_ID',
    'APPLE_API_KEY',
    'TAURI_SIGNING_PRIVATE_KEY',
    'WINDOWS_CERTIFICATE',
    'gh-release',
    'releaseDraft',
  ]) {
    assert.ok(!yaml.includes(forbidden), `Default desktop workflow must not reference ${forbidden}`)
  }
})
