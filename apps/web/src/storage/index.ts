export * from './errors'
export * from './records'
export * from './migrations'
export * from './database'
export * from './adapter'

import { createStorageAdapter, getStorageAdapter } from './adapter'
import type { StorageAdapterOptions, TraitverseStorage } from './adapter'

export type StorageAdapter = TraitverseStorage

export function createStorage(options?: StorageAdapterOptions): TraitverseStorage {
  return createStorageAdapter(options)
}

export function createTraitverseStorage(options?: StorageAdapterOptions): TraitverseStorage {
  return createStorageAdapter(options)
}

export function getStorage(): TraitverseStorage {
  return getStorageAdapter()
}

export const storage: TraitverseStorage = getStorageAdapter()
