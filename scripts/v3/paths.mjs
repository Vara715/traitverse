import { isAbsolute, relative, resolve } from 'node:path'

export function safeResultsPath(repoRoot, raw, label) {
  const resultsRoot = resolve(repoRoot, 'test-results')
  const target = resolve(repoRoot, raw)
  const rel = relative(resultsRoot, target)
  if (!rel || rel === '..' || rel.startsWith('../') || rel.startsWith('..\\') || isAbsolute(rel)) {
    throw Error(`${label} must stay strictly inside test-results/: ${raw}`)
  }
  return target
}
