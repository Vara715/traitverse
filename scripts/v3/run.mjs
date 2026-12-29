import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export const root = fileURLToPath(new URL('../../', import.meta.url))

// Only independent commands run concurrently. Always join each child, including
// on a sibling's failure, so previews and worker processes can shut down cleanly.
export function start(program, args, env = {}) {
  console.error('>', program, ...args)
  const started = performance.now()
  return new Promise(resolve => {
    const child = spawn(program, args, { cwd: root, stdio: 'inherit', env: { ...process.env, ...env } })
    child.once('error', error => console.error(error.message))
    child.once('close', (status, signal) => {
      console.error(program, ...args, 'finished in', ((performance.now() - started) / 1000).toFixed(1),
        's, exit', signal ?? status)
      resolve(status === null || status < 0 ? 1 : status)
    })
  })
}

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
