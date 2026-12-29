import { statSync } from 'node:fs'
import { run } from './run.mjs'

if (process.argv.length !== 2) throw new Error('Usage: node scripts/v3/install-locked.mjs')
const lock = new URL('../../pnpm-lock.yaml', import.meta.url)
if (!statSync(lock, { throwIfNoEntry: false })?.isFile()) throw new Error('Missing pnpm-lock.yaml')
process.exitCode = run('pnpm', ['install', '--frozen-lockfile'])
