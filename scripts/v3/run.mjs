import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export const root = fileURLToPath(new URL('../../', import.meta.url))

export function run(program, args, env = {}) {
  console.error('>', program, ...args)
  const result = spawnSync(program, args, {
    cwd: root, stdio: 'inherit', env: { ...process.env, ...env },
  })
  if (result.error) {
    console.error(result.error.message)
    return 1
  }
  if (result.signal) console.error('Terminated by', result.signal)
  return result.status ?? 1
}
