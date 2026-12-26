// Shared by the browser and the dependency-free Node proxy. Only handle plain,
// bounded JSON here. Never return matched values as diagnostics.
export const SECRET_FIELD = /(?:api[-_]?key|access[-_]?token|auth[-_]?token|refresh[-_]?token|id[-_]?token|session[-_]?token|bearer|authorization|password|passwd|passphrase|private[-_]?key|client[-_]?secret|secret[-_]?value|secret[-_]?access[-_]?key|credential|^(?:secret|token|secretRef)$)/i
export const SECRET_PATTERNS = Object.freeze([
  /-{5}BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-{5}/g,
  /\bA[KS]IA[A-Z0-9]{16}\b/g,
  /\bsk-(?:ant-|proj-|live_)?[\w-]{16,}/g,
  /\b(?:gh[pousr]_|github_pat_)\w{16,}/g,
  /\bAIza[\w-]{30,}/g,
  /\bxox[baprs]-[\w-]{15,}/g,
  /\bhttps?:\/\/[^\s/@]+@/gi,
  /\bBearer\s+[\w.~+/=-]{12,}/gi,
  /\b(?:api[-_]?key|(?:access|auth|refresh|session|id)[-_]?token|client[-_]?secret|secret[-_]?access[-_]?key|password|passwd|token|secret)["']?\s*[:=]\s*["']?[^\s"',}]{4,}/gi,
])

export function detectSecrets(text) {
  return SECRET_PATTERNS.some(pattern => {
    pattern.lastIndex = 0
    return pattern.test(text)
  }) ? ['credential'] : []
}

export function redactSecrets(text, extraValues = []) {
  let out = String(text ?? '')
  for (const value of extraValues) {
    if (value) out = out.replaceAll(value, '[REDACTED]')
  }
  for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, '[REDACTED]')
  return out
}

const tones = new Set(['cooperative', 'neutral', 'cautious', 'firm', 'urgent'])
const kinds = new Set(['request', 'offer', 'clue', 'acknowledge', 'proposal', 'accept',
  'refuse', 'depart', 'syncReady', 'syncComplete', 'syncBroken', 'expired'])

export function validTaskInput(task, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false
  if (task === 'dialogue-paraphrase') {
    return Object.keys(input).every(key => ['messageId', 'text', 'tone', 'speechKind'].includes(key)) &&
      typeof input.messageId === 'string' && /^msg:[a-zA-Z0-9_:-]{1,80}$/.test(input.messageId) &&
      typeof input.text === 'string' && input.text.length <= 240 && input.text.trim() !== '' &&
      (input.tone === undefined || tones.has(input.tone)) &&
      (input.speechKind === undefined || kinds.has(input.speechKind))
  }
  return ['traits', 'scenario', 'map'].includes(task) &&
    Object.keys(input).every(key => key === 'seed' || key === 'participantCount') &&
    (input.seed === undefined || (Number.isInteger(input.seed) && input.seed >= 0 && input.seed <= 0xffffffff)) &&
    (input.participantCount === undefined || (Number.isInteger(input.participantCount) &&
      input.participantCount >= 2 && input.participantCount <= 10))
}

// The proxy checks the response envelope before returning it to the browser.
// The client also parses every nested definition and validates the full catalog.
export function validTaskOutput(task, input, output) {
  const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  if (!record(output)) return false
  const keys = Object.keys(output)
  const countMatches = length => Number.isInteger(length) && length >= 2 && length <= 10 &&
    (input.participantCount === undefined || length === input.participantCount)
  const traits = () => Array.isArray(output.traits) && output.traits.length >= 1 && output.traits.length <= 12
  const lineup = () => Array.isArray(output.characters) && countMatches(output.characters.length)
  switch (task) {
    case 'traits':
      return keys.length === 2 && traits() && lineup()
    case 'scenario':
      return keys.every(key => ['scenario', 'traits', 'characters'].includes(key)) &&
        record(output.scenario) && Array.isArray(output.scenario.starts) && countMatches(output.scenario.starts.length) &&
        (output.traits === undefined || traits()) &&
        (output.characters === undefined || (lineup() && output.characters.length === output.scenario.starts.length))
    case 'map':
      return keys.length === 1 && record(output.map) && countMatches(output.map.defaultParticipantCount)
    case 'dialogue-paraphrase':
      return keys.length === 1 && typeof output.text === 'string' && output.text.length <= 240 && output.text.trim() !== ''
    default:
      return false
  }
}

const receiptFields = ['version', 'tasks', 'destination', 'payloadFingerprint', 'payloadBytes',
  'issuedAt', 'expiresAt', 'receiptId']

export function validReceiptShape(receipt, task) {
  return receipt && typeof receipt === 'object' && Object.keys(receipt).length === receiptFields.length &&
    receiptFields.every(key => Object.hasOwn(receipt, key)) &&
    Array.isArray(receipt.tasks) && receipt.tasks.length === 1 && receipt.tasks[0] === task &&
    typeof receipt.issuedAt === 'string' && typeof receipt.expiresAt === 'string' &&
    typeof receipt.payloadFingerprint === 'string' && /^[0-9a-f]{8}$/.test(receipt.payloadFingerprint)
}
