import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

// Keep ownership of the socket from bind through teardown. A timed-out CI
// preview on 4173 must neither block this run nor serve it stale assets.
export default async function setup() {
  const { preview } = await import('vite')
  const root = fileURLToPath(new URL('../../apps/web/', import.meta.url))
  const html = await readFile(root + 'dist/index.html', 'utf8')
  const server = await preview({ root, base: '/', preview: { host: '127.0.0.1', port: 0, strictPort: true } })
  const close = await usePreview(server, html)
  console.info('Verified production preview', process.env.PLAYWRIGHT_TEST_BASE_URL)
  return close
}

export async function usePreview(server, html) {
  const previous = process.env.PLAYWRIGHT_TEST_BASE_URL
  const close = async () => {
    if (previous === undefined) delete process.env.PLAYWRIGHT_TEST_BASE_URL
    else process.env.PLAYWRIGHT_TEST_BASE_URL = previous
    await server.close()
  }
  try {
    const { port } = server.httpServer.address()
    const origin = 'http://127.0.0.1:' + port
    const response = await fetch(origin, { signal: AbortSignal.timeout(10_000), redirect: 'error' })
    if (!response.ok || await response.text() !== html) {
      throw Error('Preview did not serve the scanned root build at ' + origin)
    }
    process.env.PLAYWRIGHT_TEST_BASE_URL = origin
    return close
  } catch (error) {
    await close()
    throw error
  }
}
