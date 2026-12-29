import { describe, expect, it, vi } from 'vitest'
import { OBSTACLE_COURSE_CONFIGURATION as course } from '../../../packages/content/src/catalog/index'
import { recordReplay } from '../../../packages/core/src/replay/index'
import { LIMITS } from '../../../packages/schema/src/index'
import { buildReplayRecord } from '../../../apps/web/src/replays/library'
import { createReplayPlayer } from '../../../apps/web/src/replays/player'
import { ReplayRecordSchema } from '../../../apps/web/src/storage/records'
import { openTraitverseDatabase, runTransaction } from '../../../apps/web/src/storage/database'
import { toStorageErrorInfo } from '../../../apps/web/src/storage/errors'
import { DATABASE_VERSION, runMigrations } from '../../../apps/web/src/storage/migrations'
import {
  SharingError, exportConfiguration, importConfiguration, inspectReplayImport, parseScenarioFragment,
} from '../../../apps/web/src/sharing/index'

describe('transaction completion', () => {
  it('waits for abort even after a successful operation, preserving commit-time quota errors', async () => {
    const tx = { error: new DOMException('Full', 'QuotaExceededError') } as IDBTransaction
    const db = { transaction: () => tx } as unknown as IDBDatabase
    const pending = runTransaction(db, ['settings'], 'readwrite', () => 'written')
    await Promise.resolve()
    tx.onabort?.call(tx, new Event('abort'))
    await expect(pending.catch(toStorageErrorInfo)).resolves.toMatchObject({ code: 'quota', recoverable: true })
  })

  it('classifies explicit aborts that carry no DOMException and settles only once', async () => {
    const tx = { error: null } as IDBTransaction
    const db = { transaction: () => tx } as unknown as IDBDatabase
    const pending = runTransaction(db, ['settings'], 'readwrite', () => 1)
    tx.onabort?.call(tx, new Event('abort'))
    tx.oncomplete?.call(tx, new Event('complete'))
    await expect(pending.catch(toStorageErrorInfo)).resolves.toMatchObject({ code: 'transaction', recoverable: true })
  })

  it('aborts a late upgrade fired after blocked and returns migration error if open succeeds without a transaction', async () => {
    const blockedReq = {
      result: { close: vi.fn() },
      error: null,
      transaction: { abort: vi.fn() },
      onupgradeneeded: null as ((ev: IDBVersionChangeEvent) => unknown) | null,
      onblocked: null as ((ev: Event) => unknown) | null,
      onerror: null as ((ev: Event) => unknown) | null,
      onsuccess: null as ((ev: Event) => unknown) | null,
    }
    const blockedFactory = { open: () => blockedReq } as unknown as IDBFactory
    const blockedPromise = openTraitverseDatabase({ factory: blockedFactory })
    blockedReq.onblocked?.(new Event('blocked'))
    expect(await blockedPromise).toMatchObject({ ok: false, error: { code: 'blocked', recoverable: true } })
    blockedReq.onupgradeneeded?.({ oldVersion: 0, newVersion: DATABASE_VERSION } as IDBVersionChangeEvent)
    expect(blockedReq.transaction.abort).toHaveBeenCalledTimes(1)

    const noTxReq = {
      result: { close: vi.fn() },
      error: null,
      transaction: null,
      onupgradeneeded: null as ((ev: IDBVersionChangeEvent) => unknown) | null,
      onblocked: null as ((ev: Event) => unknown) | null,
      onerror: null as ((ev: Event) => unknown) | null,
      onsuccess: null as ((ev: Event) => unknown) | null,
    }
    const noTxFactory = { open: () => noTxReq } as unknown as IDBFactory
    const noTxPromise = openTraitverseDatabase({ factory: noTxFactory })
    noTxReq.onupgradeneeded?.({ oldVersion: 0, newVersion: DATABASE_VERSION } as IDBVersionChangeEvent)
    noTxReq.onsuccess?.(new Event('success'))
    expect(await noTxPromise).toMatchObject({ ok: false, error: { code: 'migration', recoverable: true } })
    expect(noTxReq.result.close).toHaveBeenCalledTimes(1)
  })

  it('rejects incompatible existing index key paths and skips already-applied migration versions', () => {
    const noopDb = {
      objectStoreNames: { contains: () => true },
      createObjectStore: vi.fn(),
    } as unknown as IDBDatabase
    const noopTx = { objectStore: vi.fn() } as unknown as IDBTransaction
    runMigrations({ db: noopDb, transaction: noopTx, oldVersion: DATABASE_VERSION, newVersion: DATABASE_VERSION })
    expect(noopTx.objectStore).not.toHaveBeenCalled()

    const badTx = {
      objectStore: (name: string) => ({
        name,
        keyPath: name === 'settings' ? 'key' : name === 'preferences' ? null : 'id',
        indexNames: { contains: (idx: string) => name === 'replays' && idx === 'runId' },
        index: () => ({ keyPath: 'wrongKey' }),
        createIndex: vi.fn(),
      }),
    } as unknown as IDBTransaction
    expect(() => runMigrations({ db: noopDb, transaction: badTx, oldVersion: 0, newVersion: 1 }))
      .toThrow('Incompatible index key path for replays.runId')
  })
})

describe('replay boundaries', () => {
  const replay = recordReplay(course, { runId: 'run:fixture', throughTick: 10, checkpointInterval: 5 })

  it('rejects invalid exact payloads, misleading byte counts and non-JSON snapshot data', () => {
    const built = buildReplayRecord(replay)
    if (!built.ok) throw new Error(built.error.message)
    const record = built.value.record
    for (const invalid of [
      undefined, { ...replay, commands: 'invalid' },
      { ...replay, engineVersion: '0.8.0', padding: 'x'.repeat(LIMITS.replayBytes) },
    ]) {
      expect(ReplayRecordSchema.safeParse({ ...record, byteSize: 1, replay: invalid }).success).toBe(false)
    }
    const getter = vi.fn(() => 'unexpected')
    const legacy = Object.defineProperty({ ...replay, engineVersion: '0.8.0' }, 'extra', { enumerable: true, get: getter })
    expect(buildReplayRecord(legacy)).toMatchObject({ ok: false, error: { code: 'validation', recoverable: true } })
    expect(getter).not.toHaveBeenCalled()
    expect(() => inspectReplayImport({ ...replay, commands: null })).toThrow(SharingError)
  })

  it.each([replay, { ...replay, engineVersion: '0.8.0' }])('stops exactly at the last frame for $engineVersion', input => {
    const clearInterval = vi.fn()
    const player = createReplayPlayer(input, {
      tickIntervalMs: 10,
      clock: {
        now: () => 0,
        setInterval: () => 0 as unknown as ReturnType<typeof setInterval>,
        clearInterval,
      },
    })
    player.play()
    player.advance(100)
    expect(player.getState()).toMatchObject({ playing: false, tick: 10 })
    expect(clearInterval).toHaveBeenCalledTimes(1)
    player.play()
    expect(player.getState().tick).toBe(0)
    player.dispose()
    expect(clearInterval).toHaveBeenCalledTimes(2)
    expect(player.jumpToEnd()).toBe(false)
    expect(player.jumpToNextEvent()).toBe(false)
    expect(player.getState()).toMatchObject({ playing: false, tick: 0 })
  })
})

describe('share boundaries', () => {
  it('checks the entire envelope identically for text, bytes and object imports', () => {
    const text = exportConfiguration(course).replace(/^{/, '{"constructor":{},')
    for (const input of [text, new TextEncoder().encode(text), JSON.parse(text) as unknown]) {
      expect(() => importConfiguration(input)).toThrow(SharingError)
    }
    const envelope = JSON.parse(exportConfiguration(course)) as Record<string, unknown>
    for (const input of [{ ...envelope, exportedAt: 3 }, { ...envelope, data: JSON.stringify(course) }]) {
      expect(() => importConfiguration(input)).toThrow(SharingError)
    }
    expect(importConfiguration(course)).toEqual(course)
  })

  it('rejects ambiguous fragments before attempting decompression', async () => {
    await expect(parseScenarioFragment('#scenario=v1.AAAA&scenario=v1.AAAA')).rejects.toMatchObject({
      code: 'malformed', recoverable: true, message: expect.stringContaining('multiple'),
    })
  })
})
