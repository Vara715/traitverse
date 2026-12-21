// Named streams do not consume a parent stream when constructed. The single
// unsigned word is the entire Mulberry32 state, including for a zero seed.
export class RandomStream {
  private word: number

  constructor(state: number) {
    if (!Number.isInteger(state) || state < 0 || state > 0xffffffff) throw new RangeError('Invalid random state')
    this.word = state
  }

  static named(seed: number, name: string) {
    let word = seed ^ 0x811c9dc5
    for (let i = 0; i < name.length; i++) word = Math.imul(word ^ name.charCodeAt(i), 16777619)
    return new RandomStream(word >>> 0)
  }

  next(): number {
    this.word = (this.word + 0x6d2b79f5) >>> 0
    let x = Math.imul(this.word ^ (this.word >>> 15), this.word | 1)
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61)
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296
  }

  serialize() { return this.word }
}
