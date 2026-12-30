import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import type { Configuration, ObjectId, SimulationCommand, Snapshot, WorldObject } from '@traitverse/schema/index'
import { WorldObjectSchema } from '@traitverse/schema/content'
import { editError } from '@traitverse/core/world/edits'
import type { PlacementPreview, WorldPoint } from '@traitverse/renderer/index'
import { SimulationClientError } from '../simulation-client/index'
import type { SimulationClient, SimulationClientState } from '../simulation-client/index'
import { stripObjectPrefix } from './deriveViewModel'

export interface LiveWorldToolsProps {
  readonly client: SimulationClient | null
  readonly config: Configuration
  readonly state: SimulationClientState
  readonly pickMode: boolean
  readonly hoverPoint: WorldPoint | null
  readonly pickedPoint: (WorldPoint & { readonly nonce: number }) | null
  readonly onPickModeChange: (enabled: boolean) => void
  readonly onPreviewChange: (preview: PlacementPreview | null) => void
}

type ObjectKind = WorldObject['kind']
type FeedbackTone = 'pending' | 'accepted' | 'rejected'

interface LiveFeedback {
  readonly tone: FeedbackTone
  readonly message: string
  readonly detail: string
  readonly tick: number | null
}

const KIND_DEFAULTS: Readonly<Record<ObjectKind, { readonly width: number; readonly height: number; readonly label: string }>> = {
  resource: { width: 4, height: 4, label: 'Resource' },
  wall: { width: 6, height: 2, label: 'Obstacle (wall)' },
  rest: { width: 6, height: 6, label: 'Rest site' },
  puzzle: { width: 5, height: 6, label: 'Puzzle' },
  switch: { width: 4, height: 4, label: 'Switch' },
  gate: { width: 4, height: 16, label: 'Gate' },
  goal: { width: 4, height: 4, label: 'Goal' },
  checkpoint: { width: 4, height: 16, label: 'Checkpoint' },
}

const EMPTY_OBJECTS: readonly Snapshot['objects'][number][] = []
const EMPTY_AGENTS: readonly Snapshot['agents'][number][] = []

const KIND_OPTIONS: readonly ObjectKind[] = [
  'resource',
  'wall',
  'rest',
  'puzzle',
  'switch',
  'gate',
  'checkpoint',
  'goal',
]

function round2(value: number): number {
  return Math.round(value * 100) / 100
}

function formatNumber(value: number): string {
  return String(round2(value))
}

function parseNumber(input: string): number | null {
  const trimmed = input.trim()
  if (trimmed === '') return null
  const value = Number(trimmed)
  return Number.isFinite(value) ? value : null
}

function nextObjectId(
  kind: ObjectKind,
  objects: readonly Snapshot['objects'][number][],
  reserved: readonly string[] = [],
): string {
  const existing = new Set([
    ...objects.map((object) => stripObjectPrefix(object.id)),
    ...reserved,
  ])
  const base = `live_${kind}`
  if (!existing.has(base)) return base
  for (let index = 2; index < 10_000; index += 1) {
    const candidate = `${base}_${index}`
    if (!existing.has(candidate)) return candidate
  }
  return `${base}_${Date.now()}`
}

function objectsForEdit(objects: readonly Snapshot['objects'][number][]): Map<string, WorldObject> {
  const map = new Map<string, WorldObject>()
  for (const object of objects) {
    const rawId = stripObjectPrefix(object.id)
    map.set(rawId, {
      id: rawId,
      kind: object.kind,
      position: { x: object.position.x, y: object.position.y },
      width: object.width,
      height: object.height,
      active: object.active,
      actionIds: [],
    })
  }
  return map
}

function agentsForEdit(agents: readonly Snapshot['agents'][number][]): { readonly position: { readonly x: number; readonly y: number }; readonly radius: number }[] {
  return agents.map((agent) => ({
    position: { x: agent.position.x, y: agent.position.y },
    radius: agent.radius,
  }))
}

export function LiveWorldTools({
  client,
  config,
  state,
  pickMode,
  hoverPoint,
  pickedPoint,
  onPickModeChange,
  onPreviewChange,
}: LiveWorldToolsProps) {
  const fieldId = useId()
  const snapshotObjects = useMemo(
    () => state.snapshot?.objects ?? EMPTY_OBJECTS,
    [state.snapshot],
  )
  const snapshotAgents = useMemo(
    () => state.snapshot?.agents ?? EMPTY_AGENTS,
    [state.snapshot],
  )

  const [kind, setKind] = useState<ObjectKind>('resource')
  const [idTouched, setIdTouched] = useState(false)
  const [idInput, setIdInput] = useState(() => nextObjectId('resource', snapshotObjects))
  const [xInput, setXInput] = useState('12')
  const [yInput, setYInput] = useState('12')
  const [widthInput, setWidthInput] = useState(String(KIND_DEFAULTS.resource.width))
  const [heightInput, setHeightInput] = useState(String(KIND_DEFAULTS.resource.height))
  const [feedback, setFeedback] = useState<LiveFeedback | null>(null)
  const pendingCommandsRef = useRef(new Map<number, string>())
  const lastPickedNonceRef = useRef<number | null>(null)
  const lastPreviewRef = useRef<PlacementPreview | null>(null)

  useEffect(() => {
    if (!client) return
    const offEvents = client.onEvents((events) => {
      for (const event of events) {
        if (event.type !== 'commandApplied') continue
        const detail = pendingCommandsRef.current.get(event.commandSequence)
        if (detail === undefined) continue
        pendingCommandsRef.current.delete(event.commandSequence)
        setFeedback({
          tone: 'accepted',
          message: `Accepted at tick ${event.tick}`,
          detail,
          tick: event.tick,
        })
      }
    })
    const offRejection = client.onRejection((rejection) => {
      const sequence = rejection.commandSequence
      const matchedDetail = sequence !== null ? pendingCommandsRef.current.get(sequence) : undefined
      if (sequence !== null) pendingCommandsRef.current.delete(sequence)
      setFeedback({
        tone: 'rejected',
        message: `Rejected: ${rejection.message}`,
        detail: matchedDetail ?? `Command rejected at tick ${rejection.tick}`,
        tick: rejection.tick,
      })
    })
    const pendingCommands = pendingCommandsRef.current
    return () => {
      offEvents()
      offRejection()
      pendingCommands.clear()
    }
  }, [client])

  useEffect(() => {
    if (!pickMode) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      onPickModeChange(false)
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [pickMode, onPickModeChange])

  useEffect(() => {
    if (!pickedPoint || lastPickedNonceRef.current === pickedPoint.nonce) return
    lastPickedNonceRef.current = pickedPoint.nonce
    const width = parseNumber(widthInput) ?? KIND_DEFAULTS[kind].width
    const height = parseNumber(heightInput) ?? KIND_DEFAULTS[kind].height
    setXInput(formatNumber(pickedPoint.x - width / 2))
    setYInput(formatNumber(pickedPoint.y - height / 2))
  }, [pickedPoint, kind, widthInput, heightInput])

  const validation = useMemo(() => {
    const parsedX = parseNumber(xInput)
    const parsedY = parseNumber(yInput)
    const parsedWidth = parseNumber(widthInput)
    const parsedHeight = parseNumber(heightInput)
    const widthForPreview = parsedWidth !== null && parsedWidth > 0 ? parsedWidth : KIND_DEFAULTS[kind].width
    const heightForPreview = parsedHeight !== null && parsedHeight > 0 ? parsedHeight : KIND_DEFAULTS[kind].height
    const centeredOnHover = pickMode && hoverPoint !== null
    const effectiveX = centeredOnHover
      ? round2(hoverPoint.x - widthForPreview / 2)
      : (parsedX ?? 0)
    const effectiveY = centeredOnHover
      ? round2(hoverPoint.y - heightForPreview / 2)
      : (parsedY ?? 0)

    let reason: string | null = null
    let object: WorldObject | null = null
    if (parsedX === null || parsedY === null) {
      reason = 'Enter finite numeric X and Y positions'
    } else if (parsedWidth === null || parsedHeight === null) {
      reason = 'Enter finite numeric width and height'
    } else {
      const candidate = {
        id: idInput.trim(),
        kind,
        position: { x: effectiveX, y: effectiveY },
        width: parsedWidth,
        height: parsedHeight,
        active: kind !== 'switch',
        actionIds: [],
      }
      const parsed = WorldObjectSchema.safeParse(candidate)
      if (!parsed.success) {
        reason = parsed.error.issues[0]?.message ?? 'Invalid object definition'
      } else {
        object = parsed.data
        const command: SimulationCommand = { type: 'addObject', object: parsed.data }
        reason = editError(
          command,
          config,
          objectsForEdit(snapshotObjects),
          agentsForEdit(snapshotAgents),
        ) ?? null
      }
    }

    const preview: PlacementPreview = {
      kind,
      x: effectiveX,
      y: effectiveY,
      width: widthForPreview,
      height: heightForPreview,
      valid: reason === null,
      label: reason === null
        ? `${idInput.trim() || kind} · valid at (${effectiveX}, ${effectiveY})`
        : `Blocked: ${reason}`,
    }
    return { reason, object, preview, effectiveX, effectiveY }
  }, [
    xInput,
    yInput,
    widthInput,
    heightInput,
    idInput,
    kind,
    pickMode,
    hoverPoint,
    config,
    snapshotObjects,
    snapshotAgents,
  ])

  useEffect(() => {
    const prev = lastPreviewRef.current
    const next = validation.preview
    if (
      prev !== null &&
      prev.kind === next.kind &&
      prev.x === next.x &&
      prev.y === next.y &&
      prev.width === next.width &&
      prev.height === next.height &&
      prev.valid === next.valid &&
      prev.label === next.label
    ) {
      return
    }
    lastPreviewRef.current = next
    onPreviewChange(next)
  }, [validation.preview, onPreviewChange])

  useEffect(() => () => {
    lastPreviewRef.current = null
    onPreviewChange(null)
  }, [onPreviewChange])

  const submitCommand = useCallback(async (command: SimulationCommand, detail: string) => {
    const activeClient = client
    if (!activeClient) {
      setFeedback({
        tone: 'rejected',
        message: 'Rejected: Simulation worker is not ready',
        detail,
        tick: state.tick,
      })
      return
    }
    let sequence: number | null = null
    try {
      const wasPaused = activeClient.getState().paused
      const envelope = await activeClient.dispatch(command)
      sequence = envelope.sequence
      pendingCommandsRef.current.set(sequence, detail)
      setFeedback({
        tone: 'pending',
        message: `Queued for tick ${envelope.tick}`,
        detail,
        tick: envelope.tick,
      })
      if (wasPaused && activeClient.getState().status !== 'ended') {
        await activeClient.step()
      }
    } catch (error) {
      if (sequence !== null) pendingCommandsRef.current.delete(sequence)
      const message = error instanceof SimulationClientError || error instanceof Error
        ? error.message
        : 'Command failed'
      setFeedback({
        tone: 'rejected',
        message: `Rejected: ${message}`,
        detail,
        tick: activeClient.getState().tick,
      })
    }
  }, [client, state.tick])

  const chooseTool = useCallback((nextKind: ObjectKind) => {
    setKind(nextKind)
    const defaults = KIND_DEFAULTS[nextKind]
    setWidthInput(String(defaults.width))
    setHeightInput(String(defaults.height))
    if (!idTouched) {
      setIdInput(nextObjectId(nextKind, snapshotObjects))
    }
    onPickModeChange(true)
  }, [idTouched, snapshotObjects, onPickModeChange])

  const handleKindChange = useCallback((nextKind: ObjectKind) => {
    setKind(nextKind)
    const defaults = KIND_DEFAULTS[nextKind]
    setWidthInput(String(defaults.width))
    setHeightInput(String(defaults.height))
    if (!idTouched) {
      setIdInput(nextObjectId(nextKind, snapshotObjects))
    }
  }, [idTouched, snapshotObjects])

  const handleSubmit = useCallback((event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!validation.object) {
      setFeedback({
        tone: 'rejected',
        message: `Rejected: ${validation.reason ?? 'Invalid object'}`,
        detail: `Add ${idInput.trim() || kind}`,
        tick: state.tick,
      })
      return
    }
    const object = validation.object
    void submitCommand(
      { type: 'addObject', object },
      `Add ${object.id} (${object.kind}) at (${object.position.x}, ${object.position.y})`,
    )
    if (!idTouched) {
      setIdInput((current) =>
        current.trim() === object.id
          ? nextObjectId(kind, snapshotObjects, [object.id])
          : current)
    }
  }, [validation, idTouched, idInput, kind, snapshotObjects, state.tick, submitCommand])

  const handleRemove = useCallback((objectId: ObjectId) => {
    const command: SimulationCommand = { type: 'removeObject', objectId }
    const reason = editError(
      command,
      config,
      objectsForEdit(snapshotObjects),
      agentsForEdit(snapshotAgents),
    )
    if (reason) {
      setFeedback({
        tone: 'rejected',
        message: `Rejected: ${reason}`,
        detail: `Remove ${objectId}`,
        tick: state.tick,
      })
      return
    }
    void submitCommand(command, `Remove ${objectId}`)
  }, [config, snapshotObjects, snapshotAgents, state.tick, submitCommand])

  const feedbackClass =
    feedback?.tone === 'accepted'
      ? 'border-emerald-300 bg-emerald-50 text-emerald-950'
      : feedback?.tone === 'rejected'
        ? 'border-rose-300 bg-rose-50 text-rose-950'
        : 'border-sky-200 bg-sky-50 text-sky-950'

  return (
    <section
      id="arena-live-tools-panel"
      aria-labelledby={`${fieldId}-heading`}
      className="flex flex-col gap-3 border-t border-stone-200 bg-stone-50/80 p-3 text-xs"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 id={`${fieldId}-heading`} className="text-sm font-semibold text-stone-900">
            Live world tools
          </h3>
          <p className="mt-0.5 text-[11px] leading-relaxed text-stone-500">
            Add a resource or obstacle and remove existing objects while the run is live. Changes queue for the next tick and apply only if the core simulation accepts them.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Quick placement tools">
          <button
            type="button"
            aria-pressed={pickMode && kind === 'resource'}
            onClick={() => chooseTool('resource')}
            className={`rounded-md border px-2.5 py-1 font-medium transition focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700 ${
              pickMode && kind === 'resource'
                ? 'border-emerald-800 bg-emerald-800 text-white'
                : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-100'
            }`}
          >
            Place resource
          </button>
          <button
            type="button"
            aria-pressed={pickMode && kind === 'wall'}
            onClick={() => chooseTool('wall')}
            className={`rounded-md border px-2.5 py-1 font-medium transition focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700 ${
              pickMode && kind === 'wall'
                ? 'border-emerald-800 bg-emerald-800 text-white'
                : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-100'
            }`}
          >
            Place obstacle
          </button>
          <button
            type="button"
            aria-pressed={pickMode}
            onClick={() => onPickModeChange(!pickMode)}
            className={`rounded-md border px-2.5 py-1 font-medium transition focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700 ${
              pickMode
                ? 'border-indigo-800 bg-indigo-800 text-white'
                : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-100'
            }`}
          >
            {pickMode ? 'Stop picking' : 'Pick on arena'}
          </button>
        </div>
      </div>

      {pickMode && (
        <p className="rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-[11px] text-indigo-950">
          Pick mode active · Hover the arena to preview a valid position and click to place.{' '}
          {hoverPoint
            ? `Cursor at (${round2(hoverPoint.x)}, ${round2(hoverPoint.y)})`
            : 'Move over the arena to inspect coordinates.'}{' '}
          Press Escape to cancel.
        </p>
      )}

      <div className="grid gap-3 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]">
        <form onSubmit={handleSubmit} className="rounded-xl border border-stone-200 bg-white p-3" noValidate>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <label htmlFor={`${fieldId}-kind`} className="flex flex-col gap-1 text-[11px] font-medium text-stone-700">
              Object kind
              <select
                id={`${fieldId}-kind`}
                value={kind}
                onChange={(event) => handleKindChange(event.target.value as ObjectKind)}
                className="rounded-md border border-stone-300 bg-white px-2 py-1 text-xs text-stone-900 focus-visible:outline-2 focus-visible:outline-teal-700"
              >
                {KIND_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {KIND_DEFAULTS[option].label}
                  </option>
                ))}
              </select>
            </label>

            <label htmlFor={`${fieldId}-id`} className="col-span-1 flex flex-col gap-1 text-[11px] font-medium text-stone-700 sm:col-span-2">
              Object ID
              <input
                id={`${fieldId}-id`}
                type="text"
                value={idInput}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => {
                  setIdTouched(true)
                  setIdInput(event.target.value)
                }}
                className="rounded-md border border-stone-300 bg-white px-2 py-1 font-mono text-xs text-stone-900 focus-visible:outline-2 focus-visible:outline-teal-700"
              />
              <span className="font-normal text-[10px] text-stone-500">
                Lowercase ID without the object: prefix, e.g. live_resource_1.
              </span>
            </label>

            <label htmlFor={`${fieldId}-x`} className="flex flex-col gap-1 text-[11px] font-medium text-stone-700">
              Position X
              <input
                id={`${fieldId}-x`}
                type="number"
                step="0.5"
                value={xInput}
                onChange={(event) => setXInput(event.target.value)}
                className="rounded-md border border-stone-300 bg-white px-2 py-1 font-mono text-xs text-stone-900 focus-visible:outline-2 focus-visible:outline-teal-700"
              />
            </label>

            <label htmlFor={`${fieldId}-y`} className="flex flex-col gap-1 text-[11px] font-medium text-stone-700">
              Position Y
              <input
                id={`${fieldId}-y`}
                type="number"
                step="0.5"
                value={yInput}
                onChange={(event) => setYInput(event.target.value)}
                className="rounded-md border border-stone-300 bg-white px-2 py-1 font-mono text-xs text-stone-900 focus-visible:outline-2 focus-visible:outline-teal-700"
              />
            </label>

            <label htmlFor={`${fieldId}-width`} className="flex flex-col gap-1 text-[11px] font-medium text-stone-700">
              Width
              <input
                id={`${fieldId}-width`}
                type="number"
                step="0.5"
                value={widthInput}
                onChange={(event) => setWidthInput(event.target.value)}
                className="rounded-md border border-stone-300 bg-white px-2 py-1 font-mono text-xs text-stone-900 focus-visible:outline-2 focus-visible:outline-teal-700"
              />
            </label>

            <label htmlFor={`${fieldId}-height`} className="flex flex-col gap-1 text-[11px] font-medium text-stone-700">
              Height
              <input
                id={`${fieldId}-height`}
                type="number"
                step="0.5"
                value={heightInput}
                onChange={(event) => setHeightInput(event.target.value)}
                className="rounded-md border border-stone-300 bg-white px-2 py-1 font-mono text-xs text-stone-900 focus-visible:outline-2 focus-visible:outline-teal-700"
              />
            </label>
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <p className={`text-[11px] ${validation.reason ? 'text-rose-800' : 'text-emerald-800'}`}>
              {validation.reason
                ? `Placement blocked: ${validation.reason}`
                : `Placement ready at (${validation.effectiveX}, ${validation.effectiveY})`}
            </p>
            <button
              type="submit"
              className="rounded-md border border-teal-800 bg-teal-800 px-3 py-1.5 font-semibold text-white hover:bg-teal-900 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700"
            >
              Add object
            </button>
          </div>
        </form>

        <section
          aria-label="Current world objects"
          className="flex max-h-72 flex-col overflow-hidden rounded-xl border border-stone-200 bg-white"
        >
          <div className="flex items-center justify-between border-b border-stone-200 bg-stone-50 px-3 py-2">
            <h4 className="font-semibold text-stone-900">Current world objects</h4>
            <span className="font-mono text-[10px] text-stone-500 tabular-nums">{snapshotObjects.length} live</span>
          </div>
          {snapshotObjects.length === 0 ? (
            <p className="p-3 text-[11px] text-stone-500">No objects in the current snapshot.</p>
          ) : (
            <ul className="overflow-y-auto divide-y divide-stone-100">
              {snapshotObjects.map((object) => (
                <li key={object.id} className="flex items-center justify-between gap-2 px-3 py-1.5">
                  <div className="min-w-0">
                    <p className="truncate font-mono text-[11px] font-medium text-stone-800">{object.id}</p>
                    <p className="text-[10px] text-stone-500">
                      {object.kind} · {object.active ? 'active' : 'inactive'} · ({round2(object.position.x)}, {round2(object.position.y)}) · {object.width}×{object.height}
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label={`Remove ${object.id}`}
                    onClick={() => handleRemove(object.id)}
                    className="shrink-0 rounded-md border border-rose-300 bg-white px-2 py-1 text-[10px] font-medium text-rose-800 hover:bg-rose-50 focus-visible:outline-2 focus-visible:outline-rose-700"
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <div
        role="status"
        aria-live="polite"
        className={`rounded-lg border px-2.5 py-1.5 text-[11px] ${
          feedback ? feedbackClass : 'border-stone-200 bg-white text-stone-500'
        }`}
      >
        {feedback ? (
          <>
            <span className="font-semibold">{feedback.message}</span>
            {feedback.tick !== null && !feedback.message.includes('tick') ? ` · tick ${feedback.tick}` : ''}
            <span className="ml-1 text-current/80">— {feedback.detail}</span>
          </>
        ) : (
          'No live edit submitted yet. Accepted edits report the applied tick; rejected edits report the exact core reason.'
        )}
      </div>
    </section>
  )
}

