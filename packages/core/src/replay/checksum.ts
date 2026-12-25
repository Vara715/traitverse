import type { Replay, Snapshot } from '@traitverse/schema/index'

/** Sort object keys recursively in UTF-16 code-unit order, preserving array order. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key: string, item: unknown) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item
    const record = item as Record<string, unknown>
    const sorted: Record<string, unknown> = Object.create(null) as Record<string, unknown>
    for (const key of Object.keys(record).sort()) sorted[key] = record[key]
    return sorted
  })
}

function feedUtf8(hash: number, text: string): number {
  let value = hash
  for (const character of text) {
    let codePoint = character.codePointAt(0)!
    if (codePoint >= 0xd800 && codePoint <= 0xdfff) codePoint = 0xfffd
    if (codePoint <= 0x7f) {
      value = Math.imul(value ^ codePoint, 16777619)
    } else if (codePoint <= 0x7ff) {
      value = Math.imul(value ^ (0xc0 | (codePoint >> 6)), 16777619)
      value = Math.imul(value ^ (0x80 | (codePoint & 0x3f)), 16777619)
    } else if (codePoint <= 0xffff) {
      value = Math.imul(value ^ (0xe0 | (codePoint >> 12)), 16777619)
      value = Math.imul(value ^ (0x80 | ((codePoint >> 6) & 0x3f)), 16777619)
      value = Math.imul(value ^ (0x80 | (codePoint & 0x3f)), 16777619)
    } else {
      value = Math.imul(value ^ (0xf0 | (codePoint >> 18)), 16777619)
      value = Math.imul(value ^ (0x80 | ((codePoint >> 12) & 0x3f)), 16777619)
      value = Math.imul(value ^ (0x80 | ((codePoint >> 6) & 0x3f)), 16777619)
      value = Math.imul(value ^ (0x80 | (codePoint & 0x3f)), 16777619)
    }
  }
  return value
}

/** Unsigned 32-bit FNV-1a over the UTF-8 encoding of a string, as eight lowercase hex digits. */
export function fnv1a32(text: string): string {
  return (feedUtf8(0x811c9dc5, text) >>> 0).toString(16).padStart(8, '0')
}

/** V1 checkpoint checksum: FNV-1a over canonical compact JSON of the snapshot. */
export function snapshotChecksum(snapshot: Snapshot): string {
  return fnv1a32(canonicalJson(snapshot))
}

export function verifySnapshotChecksum(snapshot: Snapshot, checksum: string): boolean {
  return snapshotChecksum(snapshot) === checksum
}

export interface CheckpointChecksumEntry {
  readonly tick: number
  readonly checksum: string
  readonly valid: boolean
}

/** Return periodic checkpoint checksums with standalone integrity checks. */
export function listCheckpointChecksums(
  checkpoints: ReadonlyArray<{ readonly snapshot: Snapshot; readonly checksum: string }>,
): readonly CheckpointChecksumEntry[] {
  return checkpoints.map(({ snapshot, checksum }) => ({
    tick: snapshot.tick,
    checksum,
    valid: verifySnapshotChecksum(snapshot, checksum),
  }))
}

/** Verify every checkpoint checksum in a replay without re-running the simulation. */
export function verifyReplayCheckpoints(
  replay: Pick<Replay, 'checkpoints'>,
): { readonly ok: boolean; readonly entries: readonly CheckpointChecksumEntry[]; readonly invalidTicks: readonly number[] } {
  const entries = listCheckpointChecksums(replay.checkpoints)
  const invalidTicks = entries.filter(entry => !entry.valid).map(entry => entry.tick)
  return { ok: invalidTicks.length === 0, entries, invalidTicks }
}
