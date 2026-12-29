import { readFileSync } from 'node:fs'

// Keep the roster and starts aligned with tests/acceptance/runs.test.ts.
const course = JSON.parse(readFileSync(new URL('../../content/scenarios/obstacle-course.json', import.meta.url), 'utf8'))
const characters = Array.from({ length: 10 }, (_, i) => ({ ...course.characters[i % 6], id: 'runner' + i }))
const starts = characters.map(({ id }, i) => ({ templateId: id, position: { x: 10, y: 7 + i * 6 } }))
export const config = { ...course, characters, scenario: { ...course.scenario, starts } }
