export function hexColorToNumber(hex: string, fallback = 0x0f766e): number {
  const match = /^#([0-9a-fA-F]{6})$/.exec(hex)
  if (!match || !match[1]) return fallback
  const parsed = Number.parseInt(match[1], 16)
  return Number.isFinite(parsed) ? parsed : fallback
}
