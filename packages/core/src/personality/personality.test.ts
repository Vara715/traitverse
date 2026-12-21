// Keep the Vitest runtime on the JavaScript side of the headless core boundary.
import './personality.spec.mjs'
import type {
  Capabilities,
  CharacterPersonalityConfig,
  EffectiveDimensions,
  RuntimeTraitChanges,
  TemporaryState,
} from './index'

type AssertFalse<T extends false> = T
export type DistinctPersonalityTypes = [
  AssertFalse<CharacterPersonalityConfig extends RuntimeTraitChanges | TemporaryState | Capabilities ? true : false>,
  AssertFalse<RuntimeTraitChanges extends TemporaryState ? true : false>,
  AssertFalse<Capabilities extends EffectiveDimensions ? true : false>,
  AssertFalse<TemporaryState extends Capabilities ? true : false>,
]
