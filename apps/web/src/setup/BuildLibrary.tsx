import { useState } from 'react'
import {
  BUILD_BYTES, BUILD_STORE, addBuild, parseBuild, readBuilds, type CharacterBuild,
} from './workshopBuilds'
import { characterTraitTotal } from './setupModel'

interface Props {
  readonly current: CharacterBuild
  readonly onCopy: (build: CharacterBuild) => string
  readonly onReset: () => void
  readonly atMax: boolean
}

function loadLibrary() {
  try {
    return { builds: readBuilds(localStorage.getItem(BUILD_STORE)), available: true }
  } catch {
    return { builds: [], available: false }
  }
}

export function BuildLibrary({ current, onCopy, onReset, atMax }: Props) {
  const [library, setLibrary] = useState(loadLibrary)
  const [selected, setSelected] = useState(0)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const build = library.builds[selected]
  const attempt = (action: () => string) => {
    setMessage('')
    setError('')
    try {
      setMessage(action())
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The build could not be processed.')
    }
  }
  const write = (next: CharacterBuild[], index: number, text: string) => {
    localStorage.setItem(BUILD_STORE, JSON.stringify(next))
    setLibrary({ builds: next, available: true })
    setSelected(index)
    return text
  }
  const save = (item: CharacterBuild) => write(
    addBuild(library.builds, item), library.builds.length, `Saved ${item.character.name} on this device.`,
  )
  const download = () => {
    const json = JSON.stringify(current)
    parseBuild(json)
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `${current.character.id}.traitverse.json`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    return 'Character file prepared.'
  }
  return (
    <section aria-label="Character builds" className="tv-builds">
      <div>
        <strong>{current.character.name}</strong>
        <button type="button" disabled={!library.available} onClick={() => attempt(() => save(current))}>Save build</button>
        <button type="button" disabled={atMax} onClick={() => attempt(() => onCopy(current))}>Duplicate</button>
        <button type="button" onClick={() => attempt(() => {
          onReset()
          return 'Character reset to its original template.'
        })}>Reset character</button>
        <button type="button" onClick={() => attempt(download)}>Export build</button>
      </div>
      <div>
        <label>Import build
          <input type="file" accept=".json,application/json" disabled={!library.available}
            onChange={event => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (!file) return
              if (file.size > BUILD_BYTES) {
                setMessage('')
                setError('Build exceeds 128 KiB.')
                return
              }
              void file.text().then(text => {
                attempt(() => {
                  const builds = readBuilds(localStorage.getItem(BUILD_STORE))
                  return write(addBuild(builds, parseBuild(text)), builds.length, 'Imported into saved builds. Choose Add to roster to play.')
                })
              }).catch(() => { setMessage(''); setError('Unable to read this file.') })
            }} />
        </label>
        {build && <>
          <label>Saved builds
            <select value={selected} onChange={e => { setSelected(Number(e.target.value)); setMessage(''); setError('') }}>
              {library.builds.map((item, index) => (
                <option key={index} value={index}>
                  {index + 1}. {item.character.name} · {item.mode === 'equal' ? 'Balanced' : 'Sandbox'} · {characterTraitTotal(item.character).toFixed(2)} pts
                </option>
              ))}
            </select>
          </label>
          <button type="button" disabled={atMax} onClick={() => attempt(() => onCopy(build))}>Add to roster</button>
          <button type="button" onClick={() => attempt(() =>
            write(library.builds.filter((_, index) => index !== selected), 0, 'Removed from saved builds.'))}>
            Remove saved build
          </button>
        </>}
      </div>
      {atMax && <p>Remove a participant to make room for a copy.</p>}
      {!library.available && <p>Local storage is unavailable or unreadable. You can still export the current character.</p>}
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
