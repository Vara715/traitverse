// Compiled in the core project. Importing browser or Node globals must fail here.
type HostKeys = Extract<'document' | 'window' | 'process', keyof typeof globalThis>
type AssertNever<T extends never> = T
export type HeadlessCore = AssertNever<HostKeys>
