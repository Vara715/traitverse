import { AgentIdSchema, SeedSchema } from '@traitverse/schema/shared'
import { STREAM_NAMES, V3_VERSION, streamKey } from '@traitverse/schema/v3/keys'
import type { StreamName } from '@traitverse/schema/v3/keys'
import { parseStreamState } from '@traitverse/schema/v3/streams'
import type { StreamState } from '@traitverse/schema/v3/streams'
import { RandomStream } from './stream'

/** One closed, independently restorable bank per agent. No draw depends on allocation order. */
export class NamedStreams {
  private readonly streams = new Map<StreamName, RandomStream>()
  readonly seed: number
  readonly owner: StreamState['owner']

  constructor(seed: number, owner: StreamState['owner']) {
    this.seed = SeedSchema.parse(seed)
    this.owner = AgentIdSchema.parse(owner)
  }

  get(name: StreamName): RandomStream {
    let stream = this.streams.get(name)
    if (!stream) {
      // The original utility jitter retains the exact pre-V3 derivation.
      stream = RandomStream.named(this.seed, streamKey(name, this.owner))
      this.streams.set(name, stream)
    }
    return stream
  }

  serialize(): StreamState {
    const words = {} as StreamState['words']
    for (const name of STREAM_NAMES) words[name] = this.get(name).serialize()
    return { version: V3_VERSION, seed: this.seed, owner: this.owner, words }
  }

  static restore(input: unknown): NamedStreams {
    const state = parseStreamState(input)
    const bank = new NamedStreams(state.seed, state.owner)
    for (const name of STREAM_NAMES) bank.streams.set(name, new RandomStream(state.words[name]))
    return bank
  }
}
