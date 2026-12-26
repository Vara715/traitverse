import { useEffect, useRef, useState } from 'react'
import type { DialogueEvent } from '@traitverse/core/social/types'
import type { BrowserAiConfig, DialoguePresentationStore, ProviderAdapter } from '../../../../packages/ai-providers/src/index'
import {
  prepareDialogueParaphrase,
  requestDialogueParaphrase,
  type DialogueParaphraseOutcome,
  type DialogueSource,
} from './dialogueParaphrase'

export interface DialogueParaphrasePanelProps {
  readonly event: DialogueEvent
  readonly source: DialogueSource
  readonly config: BrowserAiConfig
  readonly adapter: ProviderAdapter | null
  readonly store: DialoguePresentationStore
  readonly onDisplayChange?: () => void
}

export function DialogueParaphrasePanel(props: DialogueParaphrasePanelProps) {
  const { event, source, config, adapter, store } = props
  const [pending, setPending] = useState<ReturnType<typeof prepareDialogueParaphrase>>(null)
  const [result, setResult] = useState<DialogueParaphraseOutcome | null>(null)
  const [busy, setBusy] = useState(false)
  const controller = useRef<AbortController | null>(null)

  function clear() {
    controller.current?.abort()
    controller.current = null
    setBusy(false)
    setPending(null)
    setResult(null)
  }

  const [prevInputs, setPrevInputs] = useState({ event, source, config, adapter, store })
  if (
    prevInputs.event !== event ||
    prevInputs.source !== source ||
    prevInputs.config !== config ||
    prevInputs.adapter !== adapter ||
    prevInputs.store !== store
  ) {
    setPrevInputs({ event, source, config, adapter, store })
    setBusy(false)
    setPending(null)
    setResult(null)
  }

  useEffect(() => {
    return () => {
      controller.current?.abort()
      controller.current = null
    }
  }, [event, source, config, adapter, store])

  async function approve() {
    const consentReceipt = pending?.approve()
    setPending(null)
    if (!consentReceipt || !adapter) {
      setResult({ ok: false, code: 'expired', message: 'The review expired. Review this message again.', issues: [] })
      return
    }
    const abort = new AbortController()
    controller.current = abort
    setBusy(true)
    const preview = await requestDialogueParaphrase(event, {
      source, config, adapter, consentReceipt, signal: abort.signal, maxRetries: 0,
    })
    if (abort.signal.aborted) return
    setBusy(false)
    setResult(preview)
  }

  if (!config.enabled || !adapter) return null
  return (
    <section aria-label="Dialogue wording" className="space-y-2 rounded border p-3 text-sm">
      {!pending && !result && !busy && (
        <button type="button" onClick={() => {
          const review = prepareDialogueParaphrase(event, source, config)
          if (review) setPending(review)
          else setResult({ ok: false, code: 'unavailable', message: 'This message cannot be sent for rewording.', issues: [] })
        }}>Review message for rewording</button>
      )}
      {pending && (
        <div role="dialog" aria-label="Review dialogue transmission">
          <p className="break-all">Send this content once to {pending.review.destination}?</p>
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all">{pending.review.preview}</pre>
          <button type="button" onClick={() => void approve()}>Approve and send</button>
        </div>
      )}
      {busy && <p role="status">Waiting for wording…</p>}
      {result && (!result.ok ? <p role="alert">{result.message}</p> : result.source === 'local-template'
        ? <p role="status">The original wording was kept.</p>
        : <div>
            <p>Original</p><blockquote>{result.presentation.originalText}</blockquote>
            <p>Suggested wording</p><blockquote>{result.presentation.text}</blockquote>
            <button type="button" onClick={() => {
              if (result.confirm(store)) props.onDisplayChange?.()
              clear()
            }}>Use for display</button>
          </div>)}
      {(pending || busy || result) && <button type="button" onClick={clear}>Cancel</button>}
    </section>
  )
}
