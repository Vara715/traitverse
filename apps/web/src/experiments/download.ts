export function sanitizeFilenameSegment(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'experiment'
}

export function buildExportFilename(
  scenarioId: string,
  suffix: string,
  extension: 'csv' | 'json',
  timestamp = new Date(),
): string {
  const stamp = timestamp.toISOString().replace(/[:.]/g, '-').slice(0, 19)
  return `traitverse-${sanitizeFilenameSegment(scenarioId)}-${sanitizeFilenameSegment(suffix)}-${stamp}.${extension}`
}

export function triggerTextDownload(content: string, filename: string, mimeType: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new Error('File downloads are only available in a browser environment.')
  }
  const blob = new Blob([content], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.style.display = 'none'
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  setTimeout(() => {
    URL.revokeObjectURL(url)
  }, 1000)
}
