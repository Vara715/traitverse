export const SECRET_FIELD: RegExp
export const SECRET_PATTERNS: readonly RegExp[]
export function detectSecrets(text: string): readonly string[]
export function redactSecrets(text: string, extraValues?: readonly string[]): string
export function validTaskInput(task: string, input: unknown): boolean
export function validTaskOutput(task: string, input: unknown, output: unknown): boolean
export function validReceiptShape(receipt: unknown, task: string): boolean
