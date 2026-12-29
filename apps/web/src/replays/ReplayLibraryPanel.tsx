import { useState } from 'react'
import { formatSimTime } from '../app/courseCatalog'
import type { ReplayLibraryItem } from './types'

export interface ReplayLibraryPanelProps {
  readonly items: readonly ReplayLibraryItem[]
  readonly selectedId?: string | null | undefined
  readonly loading?: boolean | undefined
  readonly error?: string | null | undefined
  readonly notice?: string | null | undefined
  readonly onOpen: (id: string) => void
  readonly onRename?: ((id: string, nextName: string) => void) | undefined
  readonly onDelete?: ((id: string) => void) | undefined
  readonly onExport?: ((id: string) => void) | undefined
  readonly onImportText?: ((jsonText: string) => void | Promise<boolean>) | undefined
}

function compatibilityBadge(item: ReplayLibraryItem): { readonly label: string; readonly className: string } {
  switch (item.compatibilityStatus) {
    case 'compatible':
      return { label: 'Exact', className: 'border-emerald-300 bg-emerald-50 text-emerald-900' }
    case 'snapshot-only':
      return { label: 'Snapshot-only', className: 'border-amber-300 bg-amber-50 text-amber-900' }
    case 'unsupported':
      return { label: 'Unsupported', className: 'border-rose-300 bg-rose-50 text-rose-900' }
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function ReplayLibraryPanel({
  items,
  selectedId = null,
  loading = false,
  error = null,
  notice = null,
  onOpen,
  onRename,
  onDelete,
  onExport,
  onImportText,
}: ReplayLibraryPanelProps) {
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draftName, setDraftName] = useState('')
  const [importDraft, setImportDraft] = useState('')
  const [importing, setImporting] = useState(false)
  const [showImport, setShowImport] = useState(false)

  const commitRename = (id: string) => {
    const trimmed = draftName.trim()
    setEditingId(null)
    if (trimmed && onRename) onRename(id, trimmed)
  }

  return (
    <section
      aria-label="Replay library"
      className="flex flex-col gap-3 rounded-2xl border border-stone-300 bg-white p-4 shadow-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-stone-900">Replay library</h2>
          <p className="text-xs text-stone-500">
            Stored separately from saved scenarios so configurations always start fresh runs.
          </p>
        </div>
        {onImportText && (
          <button
            type="button"
            onClick={() => setShowImport(prev => !prev)}
            className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium text-stone-800 hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-teal-700"
          >
            {showImport ? 'Close Import' : 'Import Replay JSON'}
          </button>
        )}
      </div>

      {error && (
        <div role="alert" className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-900">
          {error}
        </div>
      )}

      {notice && (
        <div role="status" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          {notice}
        </div>
      )}

      {showImport && onImportText && (
        <div className="flex flex-col gap-2 rounded-xl border border-stone-200 bg-stone-50 p-3">
          <label htmlFor="replay-import-json" className="text-xs font-medium text-stone-700">
            Paste exported Traitverse replay JSON
          </label>
          <textarea
            id="replay-import-json"
            value={importDraft}
            onChange={event => setImportDraft(event.target.value)}
            rows={4}
            placeholder='{"format":"traitverse-share","shareVersion":1,"kind":"replay",...}'
            className="w-full rounded-lg border border-stone-300 bg-white p-2 font-mono text-xs text-stone-900 focus-visible:outline-2 focus-visible:outline-teal-700"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setImportDraft('')
                setShowImport(false)
              }}
              className="rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-100"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={importing || !importDraft.trim()}
              onClick={async () => {
                setImporting(true)
                try {
                  const imported = await onImportText(importDraft)
                  if (imported !== false) setImportDraft('')
                  setShowImport(false)
                } finally {
                  setImporting(false)
                }
              }}
              className="rounded-lg border border-teal-800 bg-teal-800 px-3 py-1 text-xs font-semibold text-white hover:bg-teal-900 disabled:opacity-45"
            >
              Import
            </button>
          </div>
        </div>
      )}

      {loading ? (
        <p className="rounded-xl border border-dashed border-stone-300 bg-stone-50 p-4 text-xs text-stone-500">
          Loading saved replays…
        </p>
      ) : items.length === 0 ? (
        <p className="rounded-xl border border-dashed border-stone-300 bg-stone-50 p-4 text-xs text-stone-500">
          No replays saved locally yet.
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {items.map(item => {
            const badge = compatibilityBadge(item)
            const isSelected = selectedId === item.id
            const isEditing = editingId === item.id
            return (
              <li
                key={item.id}
                className={`rounded-xl border p-3 transition ${
                  isSelected
                    ? 'border-teal-600 bg-teal-50/40'
                    : 'border-stone-200 bg-white'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    {isEditing ? (
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={draftName}
                          maxLength={80}
                          onChange={event => setDraftName(event.target.value)}
                          onKeyDown={event => {
                            if (event.key === 'Enter') commitRename(item.id)
                            if (event.key === 'Escape') setEditingId(null)
                          }}
                          aria-label="Replay name"
                          className="w-full max-w-xs rounded-md border border-stone-300 px-2 py-1 text-xs text-stone-900"
                        />
                        <button
                          type="button"
                          onClick={() => commitRename(item.id)}
                          className="rounded-md border border-teal-800 bg-teal-800 px-2 py-1 text-xs font-medium text-white"
                        >
                          Save
                        </button>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="truncate text-sm font-semibold text-stone-900">{item.name}</h3>
                        <span className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold ${badge.className}`}>
                          {badge.label}
                        </span>
                      </div>
                    )}
                    <p className="mt-1 font-mono text-[11px] text-stone-500 tabular-nums">
                      {item.scenarioName ?? 'Unknown scenario'}
                      {' · '}seed {item.seed ?? '—'}
                      {' · '}engine {item.engineVersion ?? 'unknown'}
                      {' · '}{item.throughTick !== null ? `${item.throughTick} ticks (${formatSimTime(item.throughTick)})` : '—'}
                      {' · '}{item.checkpointCount} cp
                      {' · '}{formatBytes(item.byteSize)}
                    </p>
                    {item.compatibilityReason && (
                      <p className="mt-1 text-[11px] text-amber-900">{item.compatibilityReason}</p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onOpen(item.id)}
                      className="rounded-lg border border-teal-800 bg-teal-800 px-2.5 py-1 text-xs font-semibold text-white hover:bg-teal-900"
                    >
                      {item.compatibilityStatus === 'snapshot-only' ? 'View Snapshots' : 'Open'}
                    </button>
                    {onRename && !isEditing && (
                      <button
                        type="button"
                        onClick={() => {
                          setDraftName(item.name)
                          setEditingId(item.id)
                        }}
                        className="rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-50"
                      >
                        Rename
                      </button>
                    )}
                    {onExport && (
                      <button
                        type="button"
                        onClick={() => onExport(item.id)}
                        className="rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-50"
                      >
                        Export
                      </button>
                    )}
                    {onDelete && (
                      <button
                        type="button"
                        onClick={() => onDelete(item.id)}
                        className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-medium text-rose-800 hover:bg-rose-100"
                      >
                        Delete
                      </button>
                    )}
                  </div>
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
