import { readFileSync, readdirSync } from 'node:fs'
import { checkBundle } from '../../tests/acceptance/bundle.ts'

const dist = 'apps/web/dist'
console.info('Production assets checked', checkBundle(dist))
if (process.argv[2] === '/traitverse/') {
  // Print the same HTML and JS references as the CI subpath inventory.
  const entries = readdirSync(dist + '/assets').filter(name => /^index-.*\.js$/.test(name))
  const urls = new Set()
  for (const file of ['index.html', ...entries.map(name => 'assets/' + name)]) {
    const source = readFileSync(dist + '/' + file, 'utf8')
    const matches = source.match(/\/traitverse\/assets\/[^"']+/g) ?? []
    if (file === 'index.html' && !matches.length) throw Error('Missing subpath assets')
    for (const url of matches) urls.add(url)
  }
  console.info('Subpath assets', [...urls].sort())
}
