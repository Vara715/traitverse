import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { createGenerationRng, fnv1aHex, mixGenerationSeed } from '../../../packages/content/src/generation/random.ts'

const root = resolve(import.meta.dirname, '../../..')
const read = (relPath) => readFileSync(resolve(root, relPath), 'utf8')

test('reduced-motion stylesheets cover elements and pseudo-elements for both OS and app preferences', () => {
  const arenaCss = read('apps/web/src/styles/arena.css')
  assert.match(arenaCss, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.game-arena \*::before[\s\S]*?\.game-arena \*::after[\s\S]*?animation: none !important;[\s\S]*?transition: none !important;/)
  assert.match(arenaCss, /\.game-arena\[data-motion=reduced\] \*::before[\s\S]*?\.game-arena\[data-motion=reduced\] \*::after[\s\S]*?transition: none !important;[\s\S]*?animation: none !important;/)

  const gameCss = read('apps/web/src/styles/game.css')
  assert.match(gameCss, /\.game-shell\[data-motion="reduced"\] \*::before[\s\S]*?\.game-shell\[data-motion="reduced"\] \*::after/)
  assert.match(gameCss, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.game-shell \*::before[\s\S]*?\.game-shell \*::after/)
  assert.match(gameCss, /\.game-shell\[data-motion="reduced"\] \.scenario-card:hover \{ transform: none !important \}/)

  const workshopCss = read('apps/web/src/setup/workshop.css')
  assert.match(workshopCss, /\[data-reduced-motion="true"\] \.tv-orb,\s*\[data-motion="reduced"\] \.tv-orb \{ animation: none; \}/)
})

test('ArenaCanvas suppresses redundant mount setters, deduplicates previews/bubbles, and settles auto-framing', () => {
  const src = read('apps/web/src/arena/ArenaCanvas.tsx')
  assert.match(src, /export const ArenaCanvas = memo\(function ArenaCanvas\(/)
  assert.match(src, /let disposed = false/)
  assert.match(src, /const lastAppliedRef = useRef/)
  assert.match(src, /function samePlacementPreview\(/)
  assert.match(src, /function sameDialogueBubbles\(/)
  assert.match(src, /const settled =/)
  assert.match(src, /autoFrameControlRef\.current\?\.wake\(false\)/)
  assert.match(src, /autoFrameControlRef\.current\?\.wake\(true\)/)
  assert.match(src, /aspect-\[9\/16\][\s\S]*?max-w-\[min\(100%,calc\(min\(70vh,660px\)\*9\/16\)\)\]/)
  assert.match(src, /arena canvas/)
})

test('ArenaWorkspace guards async lifecycle, tightens memoization, and completes keyboard navigation', () => {
  const src = read('apps/web/src/arena/ArenaWorkspace.tsx')
  assert.doesNotMatch(src, /lastBubblesRef/)
  assert.match(src, /const mountedRef = useRef\(true\)/)
  assert.match(src, /const replayRequestIdRef = useRef\(0\)/)
  assert.match(src, /nextPlayer\.dispose\(\)/)
  assert.match(src, /const needsAgent = shownTab === 'inspector'/)
  assert.match(src, /deriveRunSummaryFromParts\(/)
  assert.match(src, /computePlaybackAvailability\(/)
  assert.match(src, /deriveEventFeedFromLists\(/)
  assert.match(src, /deriveSelectedAgentFromParts\(/)
  assert.match(src, /replayPlayer \? replayPlayer\.getState : getNull/)
  assert.match(src, /if \(mountedRef\.current\) setBusy\(false\)/)
  assert.match(src, /statusLabel=\{layoutId === 'standard' \? null : statusLabel\}/)
  assert.match(src, /event\.key === 'Home'/)
  assert.match(src, /event\.key === 'End'/)
  assert.match(src, /role="tabpanel"\s+tabIndex=\{0\}/)
  assert.match(src, /max-w-full break-words/)
})

test('LiveWorldTools, ConfirmRestartDialog, RankingPanel, ArenaStrip, and CameraToolbar follow stability invariants', () => {
  const liveTools = read('apps/web/src/arena/LiveWorldTools.tsx')
  assert.match(liveTools, /const lastPreviewRef = useRef<PlacementPreview \| null>\(null\)/)
  assert.match(liveTools, /lastPreviewRef\.current = null\s*onPreviewChange\(null\)/)

  const dialog = read('apps/web/src/arena/ConfirmRestartDialog.tsx')
  assert.match(dialog, /window\.addEventListener\('keydown', onKeyDown, true\)/)
  assert.match(dialog, /window\.removeEventListener\('keydown', onKeyDown, true\)/)

  const ranking = read('apps/web/src/arena/RankingPanel.tsx')
  assert.match(ranking, /export const RankingPanel = memo\(/)
  assert.match(ranking, /const agentsById = useMemo\(/)

  const strip = read('apps/web/src/arena/ArenaStrip.tsx')
  assert.match(strip, /export const ArenaStrip = memo\(/)
  assert.match(strip, /const allHighlights = useMemo\(/)

  const toolbar = read('apps/web/src/arena/CameraToolbar.tsx')
  assert.match(toolbar, /export const CameraToolbar = memo\(/)

  const social = read('apps/web/src/arena/SocialFeedPanel.tsx')
  assert.match(social, /export const SocialFeedPanel = memo\(/)
  assert.match(social, /useMemo\(/)
})

test('deriveViewModel uses WeakMap caches and O(1) indexes without unbounded string-keyed maps', () => {
  const src = read('apps/web/src/arena/deriveViewModel.ts')
  assert.match(src, /const eventIndexCache = new WeakMap/)
  assert.match(src, /const objectiveDescriptionsCache = new WeakMap/)
  assert.match(src, /const configIndexesCache = new WeakMap/)
  assert.match(src, /const agentStaticCache = new WeakMap/)
  assert.match(src, /readonly objectsById: ReadonlyMap/)
  assert.match(src, /sortedDecisionsByAgentCache/)
  assert.match(src, /export function deriveRunSummaryFromParts\(/)
  assert.match(src, /export function computePlaybackAvailability\(/)
  assert.match(src, /export function deriveEventFeedFromLists\(/)
  assert.match(src, /export function deriveSelectedAgentFromParts\(/)
})

test('CreateView exposes reproducible procedural generation controls, validation, fallback, preview, and launch', () => {
  const src = read('apps/web/src/app/CreateView.tsx')
  assert.match(src, /Next seed/)
  assert.match(src, /name="width"/)
  assert.match(src, /name="height"/)
  assert.match(src, /name="seed"/)
  assert.match(src, /name="count"/)
  assert.match(src, /name="template"/)
  assert.match(src, /Fingerprint: \{preview\.runtime\.procedural\.fingerprint\}/)
  assert.match(src, /Used validated fallback/)
  assert.match(src, /previewMeta\.fallbackReason/)
  assert.match(src, /role="status"/)
  assert.match(src, /role="alert"/)
  assert.match(src, /mountedRef\.current/)
  assert.match(src, /seedRef\.current\?\.focus\(\)/)
})

test('EditorWorkspace, EditorView, ScenarioBrowser, and CharacterCard enforce keyboard, focus, and mobile invariants', () => {
  const editor = read('apps/web/src/editor/EditorWorkspace.tsx')
  assert.match(editor, /if \(current\.testPlay\.active\) return/)
  assert.match(editor, /clampObjectPosition\(/)
  assert.match(editor, /clampStartPosition\(/)
  assert.match(editor, /\[data-testid="editor-validation-panel"\]/)
  assert.match(editor, /mapRef\.current\?\.focus\(\)/)
  assert.match(editor, /className="min-w-0 space-y-4"/)
  assert.match(editor, /className="min-w-0 rounded-lg border border-stone-300 bg-white p-3 shadow-sm"/)

  const editorView = read('apps/web/src/app/EditorView.tsx')
  assert.match(editorView, /role=\{noticeKind === 'error' \? 'alert' : 'status'\}/)
  assert.match(editorView, /mountedRef\.current/)
  assert.match(editorView, /setTimeout\(\(\) => URL\.revokeObjectURL\(url\), 1000\)/)

  const browser = read('apps/web/src/setup/ScenarioBrowser.tsx')
  assert.match(browser, /event\.key === 'Home'/)
  assert.match(browser, /event\.key === 'End'/)

  const card = read('apps/web/src/setup/CharacterCard.tsx')
  assert.match(card, /useMemo\(/)

  const customTrait = read('apps/web/src/setup/CustomTraitBuilder.tsx')
  assert.match(customTrait, /grid-cols-\[minmax\(5\.5rem,7\.5rem\)_minmax\(3rem,1fr\)_2\.75rem\]/)
})

test('procedural RNG helpers remain deterministic and produce distinct fingerprints across seeds', () => {
  const sample = (seed) => {
    const rng = createGenerationRng(seed)
    const values = Array.from({ length: 8 }, () => rng().toFixed(8))
    return fnv1aHex(values.join(','))
  }
  assert.equal(sample(42), sample(42))
  assert.equal(sample(20261220), sample(20261220))
  assert.notEqual(sample(42), sample(43))
  assert.equal(mixGenerationSeed(42, 0), mixGenerationSeed(42, 0))
  assert.notEqual(mixGenerationSeed(42, 0), mixGenerationSeed(42, 1))
})

test('integrated cross-package hardening preserves launchId, renderer scale keys, share hash matching, and long-duration bounds', () => {
  const appShell = read('apps/web/src/app/AppShell.tsx')
  assert.match(appShell, /const launchIdRef = useRef\(0\)/)
  assert.match(appShell, /key=\{`\$\{activeRun\.launchId\}:\$\{activeRun\.config\.scenario\.id\}:\$\{activeRun\.config\.seed\}:\$\{activeRun\.templateSetLabel\}`\}/)
  assert.match(appShell, /<ModeStandings key=\{activeRun\.launchId\} config=\{activeRun\.config\} \/>/)
  assert.match(appShell, /!\/\(\?:\^#\|&\)scenario=\/\.test\(hash\)/)
  assert.doesNotMatch(appShell, /hash\.includes\('scenario='\)/)

  const scene = read('packages/renderer/src/scene.ts')
  assert.match(scene, /private redrawObjects\([\s\S]*?const scale = this\.hooks\.getWorldScale\(\)[\s\S]*?\$\{scale\}:\$\{filterKey\}#/)
  assert.match(scene, /private redrawTrails\([\s\S]*?const scale = this\.hooks\.getWorldScale\(\)[\s\S]*?\$\{onlyAgentId \?\? 'all'\}:\$\{scale\}:/)

  const subsystems = read('packages/core/src/simulation/subsystems.ts')
  assert.match(subsystems, /const maxMessageHistory = config\.runtime\?\.extensions\?\.longDuration\.enabled\s+\? config\.runtime\.extensions\.longDuration\.maxMessageHistory : 256/)
  assert.match(subsystems, /maxMessageHistory,[\s\S]*?maxHistorySize: maxMessageHistory,/)

  const model = read('packages/core/src/simulation/model.ts')
  assert.match(model, /maxEventBuffer: Math\.min\(256, bounds\.maxHistoryEntries\)/)

  const run = read('packages/core/src/simulation/run.ts')
  assert.match(run, /private readonly periodicBytes: number\[\] = \[\]/)
  assert.match(run, /this\.checkpointBytes -= this\.periodicBytes\.shift\(\) \?\? 0/)

  const evaluator = read('packages/core/src/objectives/evaluator.ts')
  assert.match(evaluator, /if \(condition === 'lastActive'\)[\s\S]*?tryComplete\(objective, actorView, participant\)/)
})
