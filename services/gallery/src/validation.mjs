import { createHash } from 'node:crypto'
import { GalleryServiceError } from './errors.mjs'
import {
  ACTION_HANDLERS,
  COMPARATORS,
  DEFAULT_GALLERY_LIMITS,
  GALLERY_KINDS,
  GALLERY_LICENSES,
  GALLERY_STATUSES,
  MODERATION_ACTIONS,
  OBJECT_KINDS,
  REPORT_REASONS,
  REPORT_STATUSES,
  SCHEMA_LIMITS,
  STATS,
  SUPPORTED_CONFIG_VERSION,
  TRAIT_DIMENSIONS,
} from './limits.mjs'

const RESERVED_KEYS = new Set(['__proto__', 'prototype', 'constructor'])
const CONTENT_ID_RE = /^[a-z][a-z0-9_-]*$/
const ITEM_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{2,63}$/
const COLOR_RE = /^#[0-9a-fA-F]{6}$/
const TAG_RE = /^[a-z0-9][a-z0-9-]*$/
const DISALLOWED_SINGLE_LINE_RE = /[\u0000-\u001F\u007F\u200E\u200F\u202A-\u202E\u2066-\u2069]/
const DISALLOWED_MULTILINE_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200E\u200F\u202A-\u202E\u2066-\u2069]/
const DIMENSION_SET = new Set(TRAIT_DIMENSIONS)
const ACTION_HANDLER_SET = new Set(ACTION_HANDLERS)
const OBJECT_KIND_SET = new Set(OBJECT_KINDS)
const STAT_SET = new Set(STATS)
const COMPARATOR_SET = new Set(COMPARATORS)
const KIND_SET = new Set(GALLERY_KINDS)
const LICENSE_SET = new Set(GALLERY_LICENSES)
const STATUS_SET = new Set(GALLERY_STATUSES)
const REPORT_REASON_SET = new Set(REPORT_REASONS)
const REPORT_STATUS_SET = new Set(REPORT_STATUSES)
const MODERATION_ACTION_SET = new Set(MODERATION_ACTIONS)

/**
 * Count UTF-8 bytes without allocating a full Buffer when inspecting strings.
 * @param {string} text
 * @returns {number}
 */
export function utf8ByteLength(text) {
  let bytes = 0
  for (const ch of text) {
    const point = ch.codePointAt(0) ?? 0
    bytes += point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4
  }
  return bytes
}

/**
 * @param {string} message
 */
function failValidation(message) {
  return new GalleryServiceError('validation', 400, message)
}

/**
 * @param {string} message
 */
function failTooLarge(message) {
  return new GalleryServiceError('too-large', 413, message)
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/**
 * Reject non-JSON structures, reserved keys, circular references, deep nesting,
 * excessive node counts, and oversized compact UTF-8 payloads before schema checks.
 * @param {unknown} value
 * @param {number} maxBytes
 * @param {string} label
 */
export function assertBoundedJsonValue(value, maxBytes, label) {
  let size = 0
  let nodes = 0
  const ancestors = new Set()

  const charge = (amount) => {
    size += amount
    if (size > maxBytes) {
      throw failTooLarge(`${label} exceeds the ${maxBytes}-byte limit.`)
    }
  }

  const chargeString = (text) => {
    if (text.length > maxBytes - size) {
      throw failTooLarge(`${label} exceeds the ${maxBytes}-byte limit.`)
    }
    charge(utf8ByteLength(JSON.stringify(text)))
  }

  const visit = (item, depth) => {
    if (++nodes > SCHEMA_LIMITS.jsonNodes) {
      throw failTooLarge(`${label} contains too many JSON values.`)
    }
    if (depth > SCHEMA_LIMITS.jsonDepth) {
      throw failTooLarge(`${label} JSON nesting is too deep.`)
    }
    if (item === null || typeof item === 'boolean') {
      charge(item === false ? 5 : 4)
      return
    }
    if (typeof item === 'number') {
      if (!Number.isFinite(item)) {
        throw failValidation(`${label} contains a non-finite number.`)
      }
      charge(String(item).length)
      return
    }
    if (typeof item === 'string') {
      chargeString(item)
      return
    }
    if (typeof item !== 'object') {
      throw failValidation(`${label} must contain only plain JSON values.`)
    }
    const isArr = Array.isArray(item)
    const proto = Object.getPrototypeOf(item)
    if (isArr ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) {
      throw failValidation(`${label} must contain only plain JSON objects or arrays.`)
    }
    if (ancestors.has(item)) {
      throw failValidation(`${label} contains a circular reference.`)
    }
    if (isArr && item.length > SCHEMA_LIMITS.jsonArrayItems) {
      throw failTooLarge(`${label} array exceeds ${SCHEMA_LIMITS.jsonArrayItems} items.`)
    }
    ancestors.add(item)
    charge(2)
    const keys = Reflect.ownKeys(item)
    if (keys.length > (isArr ? item.length + 1 : SCHEMA_LIMITS.jsonProperties)) {
      throw failTooLarge(`${label} object has too many properties.`)
    }
    let count = 0
    for (const key of keys) {
      if (isArr && key === 'length') continue
      if (typeof key !== 'string') {
        throw failValidation(`${label} contains a non-string property key.`)
      }
      if (RESERVED_KEYS.has(key)) {
        throw failValidation(`${label} contains reserved property name "${key}".`)
      }
      if (isArr && key !== String(count)) {
        throw failValidation(`${label} must not contain sparse arrays.`)
      }
      const desc = Object.getOwnPropertyDescriptor(item, key)
      if (!desc || !desc.enumerable || !('value' in desc)) {
        throw failValidation(`${label} must contain enumerable data properties.`)
      }
      if (count++) charge(1)
      if (!isArr) {
        chargeString(key)
        charge(1)
      }
      visit(desc.value, depth + 1)
    }
    if (isArr && count !== item.length) {
      throw failValidation(`${label} must not contain sparse arrays.`)
    }
    ancestors.delete(item)
  }

  visit(value, 0)
}

/**
 * Assert an object contains only keys from `allowed`.
 * @param {unknown} value
 * @param {string[]} allowed
 * @param {string} path
 * @returns {Record<string, unknown>}
 */
function expectStrictObject(value, allowed, path) {
  if (!isPlainObject(value)) {
    throw failValidation(`${path} must be an object.`)
  }
  const allowedSet = new Set(allowed)
  for (const key of Object.keys(value)) {
    if (RESERVED_KEYS.has(key) || !allowedSet.has(key)) {
      throw failValidation(`${path} contains unexpected field "${key}".`)
    }
  }
  return value
}

/**
 * @param {unknown} value
 * @param {string} path
 * @param {{ min?: number, max: number, multiline?: boolean, trim?: boolean, allowEmpty?: boolean }} opts
 * @returns {string}
 */
function expectSafeString(value, path, opts) {
  if (typeof value !== 'string') {
    throw failValidation(`${path} must be a string.`)
  }
  const normalized = opts.trim === false ? value : value.trim()
  const min = opts.allowEmpty ? 0 : (opts.min ?? 1)
  if (normalized.length < min || normalized.length > opts.max) {
    throw failValidation(`${path} must be between ${min} and ${opts.max} characters.`)
  }
  const forbidden = opts.multiline ? DISALLOWED_MULTILINE_RE : DISALLOWED_SINGLE_LINE_RE
  if (forbidden.test(normalized)) {
    throw failValidation(`${path} contains disallowed control or bidirectional formatting characters.`)
  }
  return normalized
}

/**
 * @param {unknown} value
 * @param {string} path
 * @returns {string}
 */
function expectContentId(value, path) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 48 || !CONTENT_ID_RE.test(value)) {
    throw failValidation(`${path} must be a lowercase content ID up to 48 characters.`)
  }
  return value
}

/**
 * @param {unknown} value
 * @param {string} path
 * @returns {string}
 */
export function expectItemId(value, path = 'id') {
  if (typeof value !== 'string' || !ITEM_ID_RE.test(value)) {
    throw failValidation(`${path} is not a valid gallery item ID.`)
  }
  return value
}

/**
 * @param {unknown} value
 * @param {string} path
 * @param {number} max
 * @param {number} [min]
 * @returns {number}
 */
function expectInt(value, path, max, min = 0) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw failValidation(`${path} must be an integer between ${min} and ${max}.`)
  }
  return value
}

/**
 * @param {unknown} value
 * @param {string} path
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function expectFinite(value, path, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw failValidation(`${path} must be a finite number between ${min} and ${max}.`)
  }
  return value
}

/**
 * @param {unknown} value
 * @param {string} path
 * @returns {number}
 */
function expectPositiveFinite(value, path) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > SCHEMA_LIMITS.worldExtent) {
    throw failValidation(`${path} must be a positive number up to ${SCHEMA_LIMITS.worldExtent}.`)
  }
  return value
}

/**
 * @param {unknown} value
 * @param {string} path
 * @returns {boolean}
 */
function expectBool(value, path) {
  if (typeof value !== 'boolean') {
    throw failValidation(`${path} must be a boolean.`)
  }
  return value
}

/**
 * @param {unknown} value
 * @param {string} path
 * @returns {string}
 */
function expectColor(value, path) {
  if (typeof value !== 'string' || !COLOR_RE.test(value)) {
    throw failValidation(`${path} must be a #RRGGBB hex color.`)
  }
  return value
}

/**
 * @param {unknown} value
 * @param {string} path
 * @returns {{ x: number, y: number }}
 */
function validatePoint(value, path) {
  const obj = expectStrictObject(value, ['x', 'y'], path)
  return {
    x: expectFinite(obj.x, `${path}.x`, 0, SCHEMA_LIMITS.worldExtent),
    y: expectFinite(obj.y, `${path}.y`, 0, SCHEMA_LIMITS.worldExtent),
  }
}

/**
 * @param {unknown} root
 * @param {string} path
 * @param {Set<string>} knownObjects
 */
function validatePredicate(root, path, knownObjects) {
  assertBoundedJsonValue(root, SCHEMA_LIMITS.ruleBytes, path)
  let nodes = 0
  let references = 0

  /**
   * @param {unknown} node
   * @param {string} currentPath
   * @param {number} depth
   * @returns {Record<string, unknown>}
   */
  const visit = (node, currentPath, depth) => {
    if (depth > SCHEMA_LIMITS.ruleDepth) {
      throw failValidation(`${currentPath} exceeds predicate depth limit (${SCHEMA_LIMITS.ruleDepth}).`)
    }
    if (++nodes > SCHEMA_LIMITS.ruleNodes) {
      throw failValidation(`${currentPath} exceeds predicate node limit (${SCHEMA_LIMITS.ruleNodes}).`)
    }
    if (!isPlainObject(node)) {
      throw failValidation(`${currentPath} must be an object.`)
    }
    const op = node.op
    if (op === 'always') {
      expectStrictObject(node, ['op'], currentPath)
      return { op: 'always' }
    }
    if (op === 'atObject') {
      const obj = expectStrictObject(node, ['op', 'objectId'], currentPath)
      const objectId = expectContentId(obj.objectId, `${currentPath}.objectId`)
      if (++references > SCHEMA_LIMITS.ruleReferences) {
        throw failValidation(`${currentPath} exceeds predicate object reference limit.`)
      }
      if (!knownObjects.has(objectId)) {
        throw failValidation(`${currentPath}.objectId references unknown object "${objectId}".`)
      }
      return { op: 'atObject', objectId }
    }
    if (op === 'objectActive') {
      const obj = expectStrictObject(node, ['op', 'objectId', 'value'], currentPath)
      const objectId = expectContentId(obj.objectId, `${currentPath}.objectId`)
      if (++references > SCHEMA_LIMITS.ruleReferences) {
        throw failValidation(`${currentPath} exceeds predicate object reference limit.`)
      }
      if (!knownObjects.has(objectId)) {
        throw failValidation(`${currentPath}.objectId references unknown object "${objectId}".`)
      }
      return { op: 'objectActive', objectId, value: expectBool(obj.value, `${currentPath}.value`) }
    }
    if (op === 'compareStat') {
      const obj = expectStrictObject(node, ['op', 'stat', 'cmp', 'value'], currentPath)
      if (typeof obj.stat !== 'string' || !STAT_SET.has(obj.stat)) {
        throw failValidation(`${currentPath}.stat is invalid.`)
      }
      if (typeof obj.cmp !== 'string' || !COMPARATOR_SET.has(obj.cmp)) {
        throw failValidation(`${currentPath}.cmp is invalid.`)
      }
      return {
        op: 'compareStat',
        stat: obj.stat,
        cmp: obj.cmp,
        value: expectFinite(obj.value, `${currentPath}.value`, 0, 1),
      }
    }
    if (op === 'not') {
      const obj = expectStrictObject(node, ['op', 'child'], currentPath)
      return { op: 'not', child: visit(obj.child, `${currentPath}.child`, depth + 1) }
    }
    if (op === 'all' || op === 'any') {
      const obj = expectStrictObject(node, ['op', 'children'], currentPath)
      if (!Array.isArray(obj.children) || obj.children.length < 1 || obj.children.length > SCHEMA_LIMITS.ruleChildren) {
        throw failValidation(`${currentPath}.children must contain 1 to ${SCHEMA_LIMITS.ruleChildren} items.`)
      }
      return {
        op,
        children: obj.children.map((child, i) => visit(child, `${currentPath}.children[${i}]`, depth + 1)),
      }
    }
    throw failValidation(`${currentPath}.op is not a supported predicate operator.`)
  }

  return visit(root, path, 1)
}

/**
 * @param {unknown} raw
 * @param {string} path
 * @param {Set<string>} knownObjects
 */
function validateEffect(raw, path, knownObjects) {
  if (!isPlainObject(raw)) {
    throw failValidation(`${path} must be an object.`)
  }
  if (raw.op === 'changeStat') {
    const obj = expectStrictObject(raw, ['op', 'stat', 'delta'], path)
    if (typeof obj.stat !== 'string' || !STAT_SET.has(obj.stat)) {
      throw failValidation(`${path}.stat is invalid.`)
    }
    return {
      op: 'changeStat',
      stat: obj.stat,
      delta: expectFinite(obj.delta, `${path}.delta`, -1, 1),
    }
  }
  if (raw.op === 'setObjectActive') {
    const obj = expectStrictObject(raw, ['op', 'objectId', 'value'], path)
    const objectId = expectContentId(obj.objectId, `${path}.objectId`)
    if (!knownObjects.has(objectId)) {
      throw failValidation(`${path}.objectId references unknown object "${objectId}".`)
    }
    return {
      op: 'setObjectActive',
      objectId,
      value: expectBool(obj.value, `${path}.value`),
    }
  }
  throw failValidation(`${path}.op is not a supported effect operator.`)
}

/**
 * Validate a TraitDefinition payload strictly.
 * @param {unknown} input
 * @param {string} [path]
 * @param {number} [maxBytes]
 */
export function validateTraitPayload(
  input,
  path = 'payload',
  maxBytes = DEFAULT_GALLERY_LIMITS.maxTraitPayloadBytes,
) {
  assertBoundedJsonValue(input, maxBytes, path)
  const obj = expectStrictObject(input, ['id', 'name', 'description', 'color', 'modifiers'], path)
  const id = expectContentId(obj.id, `${path}.id`)
  const name = expectSafeString(obj.name, `${path}.name`, { max: 80, trim: false })
  const description = expectSafeString(obj.description, `${path}.description`, {
    max: 512,
    multiline: true,
    trim: false,
    allowEmpty: true,
  })
  const color = expectColor(obj.color, `${path}.color`)
  if (!Array.isArray(obj.modifiers) || obj.modifiers.length > TRAIT_DIMENSIONS.length) {
    throw failValidation(`${path}.modifiers must be an array of at most ${TRAIT_DIMENSIONS.length} entries.`)
  }
  const seenDims = new Set()
  const modifiers = obj.modifiers.map((entry, idx) => {
    const modPath = `${path}.modifiers[${idx}]`
    const mod = expectStrictObject(entry, ['dimension', 'value'], modPath)
    if (typeof mod.dimension !== 'string' || !DIMENSION_SET.has(mod.dimension)) {
      throw failValidation(`${modPath}.dimension is invalid.`)
    }
    if (seenDims.has(mod.dimension)) {
      throw failValidation(`${path}.modifiers contains duplicate dimension "${mod.dimension}".`)
    }
    seenDims.add(mod.dimension)
    return {
      dimension: mod.dimension,
      value: expectFinite(mod.value, `${modPath}.value`, -1, 1),
    }
  })
  return { id, name, description, color, modifiers }
}

/**
 * Validate a full Traitverse Configuration (map/scenario) payload strictly.
 * Mirrors packages/schema/src/content.ts including bounds and cross-references.
 * @param {unknown} input
 * @param {string} [path]
 * @param {number} [maxBytes]
 */
export function validateMapConfigurationPayload(
  input,
  path = 'payload',
  maxBytes = DEFAULT_GALLERY_LIMITS.maxMapPayloadBytes,
) {
  assertBoundedJsonValue(input, maxBytes, path)
  const obj = expectStrictObject(
    input,
    ['kind', 'configVersion', 'seed', 'scenario', 'characters', 'traits', 'actions'],
    path,
  )
  if (obj.kind !== 'configuration') {
    throw failValidation(`${path}.kind must be "configuration".`)
  }
  if (obj.configVersion !== SUPPORTED_CONFIG_VERSION) {
    throw failValidation(`${path}.configVersion must be ${SUPPORTED_CONFIG_VERSION}.`)
  }
  const seed = expectInt(obj.seed, `${path}.seed`, SCHEMA_LIMITS.maxSeed)

  if (!Array.isArray(obj.traits) || obj.traits.length < 1 || obj.traits.length > SCHEMA_LIMITS.traits) {
    throw failValidation(`${path}.traits must contain 1 to ${SCHEMA_LIMITS.traits} entries.`)
  }
  const traitIds = new Set()
  const traits = obj.traits.map((t, i) => {
    const trait = validateTraitPayload(t, `${path}.traits[${i}]`, SCHEMA_LIMITS.configBytes)
    if (traitIds.has(trait.id)) {
      throw failValidation(`${path}.traits contains duplicate id "${trait.id}".`)
    }
    traitIds.add(trait.id)
    return trait
  })

  if (!Array.isArray(obj.characters) || obj.characters.length < 2 || obj.characters.length > SCHEMA_LIMITS.agents) {
    throw failValidation(`${path}.characters must contain 2 to ${SCHEMA_LIMITS.agents} entries.`)
  }
  const characterIds = new Set()
  const characters = obj.characters.map((c, i) => {
    const cPath = `${path}.characters[${i}]`
    const ch = expectStrictObject(c, ['id', 'name', 'color', 'traits'], cPath)
    const id = expectContentId(ch.id, `${cPath}.id`)
    if (characterIds.has(id)) {
      throw failValidation(`${path}.characters contains duplicate id "${id}".`)
    }
    characterIds.add(id)
    const name = expectSafeString(ch.name, `${cPath}.name`, { max: 80, trim: false })
    const color = expectColor(ch.color, `${cPath}.color`)
    if (!Array.isArray(ch.traits) || ch.traits.length < 1 || ch.traits.length > SCHEMA_LIMITS.traits) {
      throw failValidation(`${cPath}.traits must contain 1 to ${SCHEMA_LIMITS.traits} entries.`)
    }
    const seenTraitRefs = new Set()
    const charTraits = ch.traits.map((tr, j) => {
      const trPath = `${cPath}.traits[${j}]`
      const ref = expectStrictObject(tr, ['traitId', 'intensity'], trPath)
      const traitId = expectContentId(ref.traitId, `${trPath}.traitId`)
      if (seenTraitRefs.has(traitId)) {
        throw failValidation(`${cPath}.traits contains duplicate traitId "${traitId}".`)
      }
      if (!traitIds.has(traitId)) {
        throw failValidation(`${trPath}.traitId references unknown trait "${traitId}".`)
      }
      seenTraitRefs.add(traitId)
      return {
        traitId,
        intensity: expectFinite(ref.intensity, `${trPath}.intensity`, 0, 1),
      }
    })
    return { id, name, color, traits: charTraits }
  })

  const sc = expectStrictObject(
    obj.scenario,
    ['id', 'name', 'width', 'height', 'tickLimit', 'objects', 'starts', 'objectives'],
    `${path}.scenario`,
  )
  const scenarioId = expectContentId(sc.id, `${path}.scenario.id`)
  const scenarioName = expectSafeString(sc.name, `${path}.scenario.name`, { max: 80, trim: false })
  const width = expectPositiveFinite(sc.width, `${path}.scenario.width`)
  const height = expectPositiveFinite(sc.height, `${path}.scenario.height`)
  const tickLimit = sc.tickLimit === null
    ? null
    : expectInt(sc.tickLimit, `${path}.scenario.tickLimit`, SCHEMA_LIMITS.tick, 1)

  if (!Array.isArray(sc.objects) || sc.objects.length > SCHEMA_LIMITS.objects) {
    throw failValidation(`${path}.scenario.objects must contain at most ${SCHEMA_LIMITS.objects} items.`)
  }
  const objectIds = new Set()
  const rawObjects = sc.objects.map((o, i) => {
    const oPath = `${path}.scenario.objects[${i}]`
    const wo = expectStrictObject(o, ['id', 'kind', 'position', 'width', 'height', 'active', 'actionIds'], oPath)
    const id = expectContentId(wo.id, `${oPath}.id`)
    if (objectIds.has(id)) {
      throw failValidation(`${path}.scenario.objects contains duplicate id "${id}".`)
    }
    objectIds.add(id)
    if (typeof wo.kind !== 'string' || !OBJECT_KIND_SET.has(wo.kind)) {
      throw failValidation(`${oPath}.kind is invalid.`)
    }
    const position = validatePoint(wo.position, `${oPath}.position`)
    const objWidth = expectPositiveFinite(wo.width, `${oPath}.width`)
    const objHeight = expectPositiveFinite(wo.height, `${oPath}.height`)
    if (position.x + objWidth > width || position.y + objHeight > height) {
      throw failValidation(`${oPath} extends beyond the scenario bounds.`)
    }
    const active = expectBool(wo.active, `${oPath}.active`)
    if (!Array.isArray(wo.actionIds) || wo.actionIds.length > SCHEMA_LIMITS.actions) {
      throw failValidation(`${oPath}.actionIds must be an array of at most ${SCHEMA_LIMITS.actions} IDs.`)
    }
    const seenActions = new Set()
    const actionIds = wo.actionIds.map((aid, j) => {
      const idVal = expectContentId(aid, `${oPath}.actionIds[${j}]`)
      if (seenActions.has(idVal)) {
        throw failValidation(`${oPath}.actionIds contains duplicate "${idVal}".`)
      }
      seenActions.add(idVal)
      return idVal
    })
    return { id, kind: wo.kind, position, width: objWidth, height: objHeight, active, actionIds }
  })

  if (!Array.isArray(obj.actions) || obj.actions.length > SCHEMA_LIMITS.actions) {
    throw failValidation(`${path}.actions must contain at most ${SCHEMA_LIMITS.actions} entries.`)
  }
  const actionIds = new Set()
  const actions = obj.actions.map((a, i) => {
    const aPath = `${path}.actions[${i}]`
    const act = expectStrictObject(
      a,
      ['id', 'name', 'handler', 'precondition', 'effects', 'durationTicks', 'energyCost', 'interruptible'],
      aPath,
    )
    const id = expectContentId(act.id, `${aPath}.id`)
    if (actionIds.has(id)) {
      throw failValidation(`${path}.actions contains duplicate id "${id}".`)
    }
    actionIds.add(id)
    const name = expectSafeString(act.name, `${aPath}.name`, { max: 80, trim: false })
    if (typeof act.handler !== 'string' || !ACTION_HANDLER_SET.has(act.handler)) {
      throw failValidation(`${aPath}.handler is invalid.`)
    }
    const precondition = validatePredicate(act.precondition, `${aPath}.precondition`, objectIds)
    if (!Array.isArray(act.effects) || act.effects.length > SCHEMA_LIMITS.effects) {
      throw failValidation(`${aPath}.effects must contain at most ${SCHEMA_LIMITS.effects} items.`)
    }
    const effects = act.effects.map((eff, j) => validateEffect(eff, `${aPath}.effects[${j}]`, objectIds))
    const durationTicks = expectInt(act.durationTicks, `${aPath}.durationTicks`, SCHEMA_LIMITS.durationTicks, 1)
    const energyCost = expectFinite(act.energyCost, `${aPath}.energyCost`, 0, 1)
    const interruptible = expectBool(act.interruptible, `${aPath}.interruptible`)
    return { id, name, handler: act.handler, precondition, effects, durationTicks, energyCost, interruptible }
  })

  for (const [i, wo] of rawObjects.entries()) {
    for (const [j, aid] of wo.actionIds.entries()) {
      if (!actionIds.has(aid)) {
        throw failValidation(`${path}.scenario.objects[${i}].actionIds[${j}] references unknown action "${aid}".`)
      }
    }
  }

  if (!Array.isArray(sc.starts) || sc.starts.length !== characters.length) {
    throw failValidation(`${path}.scenario.starts must contain exactly one start per character.`)
  }
  const seenStarts = new Set()
  const starts = sc.starts.map((s, i) => {
    const sPath = `${path}.scenario.starts[${i}]`
    const st = expectStrictObject(s, ['templateId', 'position'], sPath)
    const templateId = expectContentId(st.templateId, `${sPath}.templateId`)
    if (seenStarts.has(templateId)) {
      throw failValidation(`${path}.scenario.starts contains duplicate templateId "${templateId}".`)
    }
    if (!characterIds.has(templateId)) {
      throw failValidation(`${sPath}.templateId references unknown character "${templateId}".`)
    }
    seenStarts.add(templateId)
    const position = validatePoint(st.position, `${sPath}.position`)
    if (position.x > width || position.y > height) {
      throw failValidation(`${sPath}.position is outside the scenario bounds.`)
    }
    return { templateId, position }
  })

  if (!Array.isArray(sc.objectives) || sc.objectives.length < 1 || sc.objectives.length > SCHEMA_LIMITS.objectives) {
    throw failValidation(`${path}.scenario.objectives must contain 1 to ${SCHEMA_LIMITS.objectives} entries.`)
  }
  const objectiveIds = new Set()
  const objectives = sc.objectives.map((o, i) => {
    const oPath = `${path}.scenario.objectives[${i}]`
    const ob = expectStrictObject(o, ['id', 'name', 'completeWhen'], oPath)
    const id = expectContentId(ob.id, `${oPath}.id`)
    if (objectiveIds.has(id)) {
      throw failValidation(`${path}.scenario.objectives contains duplicate id "${id}".`)
    }
    objectiveIds.add(id)
    const name = expectSafeString(ob.name, `${oPath}.name`, { max: 80, trim: false })
    const completeWhen = validatePredicate(ob.completeWhen, `${oPath}.completeWhen`, objectIds)
    return { id, name, completeWhen }
  })

  return {
    kind: 'configuration',
    configVersion: SUPPORTED_CONFIG_VERSION,
    seed,
    scenario: {
      id: scenarioId,
      name: scenarioName,
      width,
      height,
      tickLimit,
      objects: rawObjects,
      starts,
      objectives,
    },
    characters,
    traits,
    actions,
  }
}

/**
 * Validate a publish request body. Requires explicit user consent and never trusts
 * client-supplied owner IDs, statuses, or moderation metadata.
 * @param {unknown} input
 * @param {typeof DEFAULT_GALLERY_LIMITS} [limits]
 */
export function validatePublishRequest(input, limits = DEFAULT_GALLERY_LIMITS) {
  assertBoundedJsonValue(input, limits.maxPublishRequestBytes, 'Publish request')
  const obj = expectStrictObject(
    input,
    ['kind', 'title', 'summary', 'tags', 'attribution', 'payload', 'explicitConsent'],
    'publish',
  )
  if (obj.explicitConsent !== true) {
    throw failValidation('Publishing requires explicit user consent (explicitConsent: true).')
  }
  if (typeof obj.kind !== 'string' || !KIND_SET.has(obj.kind)) {
    throw failValidation('publish.kind must be "map" or "trait".')
  }
  const title = expectSafeString(obj.title, 'publish.title', { max: limits.maxTitleLength })
  const summary = expectSafeString(obj.summary, 'publish.summary', {
    max: limits.maxSummaryLength,
    multiline: true,
    allowEmpty: true,
  })

  const rawTags = obj.tags ?? []
  if (!Array.isArray(rawTags) || rawTags.length > limits.maxTags) {
    throw failValidation(`publish.tags must be an array of at most ${limits.maxTags} tags.`)
  }
  const seenTags = new Set()
  const tags = []
  for (let i = 0; i < rawTags.length; i++) {
    const tag = expectSafeString(rawTags[i], `publish.tags[${i}]`, { max: limits.maxTagLength }).toLowerCase()
    if (!TAG_RE.test(tag)) {
      throw failValidation(`publish.tags[${i}] must contain only lowercase letters, digits, and hyphens.`)
    }
    if (!seenTags.has(tag)) {
      seenTags.add(tag)
      tags.push(tag)
    }
  }

  const attr = expectStrictObject(
    obj.attribution,
    ['authorName', 'license', 'note', 'sourceItemId'],
    'publish.attribution',
  )
  const authorName = expectSafeString(attr.authorName, 'publish.attribution.authorName', {
    max: limits.maxAuthorNameLength,
  })
  if (typeof attr.license !== 'string' || !LICENSE_SET.has(attr.license)) {
    throw failValidation(`publish.attribution.license must be one of: ${GALLERY_LICENSES.join(', ')}.`)
  }
  const note = attr.note === undefined
    ? undefined
    : expectSafeString(attr.note, 'publish.attribution.note', {
      max: limits.maxAttributionNoteLength,
      multiline: true,
      allowEmpty: true,
    })
  const sourceItemId = attr.sourceItemId === undefined || attr.sourceItemId === null
    ? undefined
    : expectItemId(attr.sourceItemId, 'publish.attribution.sourceItemId')

  const payload = obj.kind === 'map'
    ? validateMapConfigurationPayload(obj.payload, 'publish.payload', limits.maxMapPayloadBytes)
    : validateTraitPayload(obj.payload, 'publish.payload', limits.maxTraitPayloadBytes)

  const canonicalJson = JSON.stringify(payload)
  const payloadBytes = utf8ByteLength(canonicalJson)
  const contentHash = createHash('sha256').update(canonicalJson, 'utf8').digest('hex')

  return {
    kind: obj.kind,
    title,
    summary,
    tags,
    attribution: {
      authorName,
      license: attr.license,
      ...(note ? { note } : {}),
      ...(sourceItemId ? { sourceItemId } : {}),
    },
    payload,
    payloadBytes,
    contentHash,
  }
}

/**
 * @param {unknown} input
 * @param {typeof DEFAULT_GALLERY_LIMITS} [limits]
 */
export function validateReportRequest(input, limits = DEFAULT_GALLERY_LIMITS) {
  assertBoundedJsonValue(input, limits.maxReportRequestBytes, 'Report request')
  const obj = expectStrictObject(input, ['reason', 'details'], 'report')
  if (typeof obj.reason !== 'string' || !REPORT_REASON_SET.has(obj.reason)) {
    throw failValidation(`report.reason must be one of: ${REPORT_REASONS.join(', ')}.`)
  }
  const details = obj.details === undefined
    ? ''
    : expectSafeString(obj.details, 'report.details', {
      max: limits.maxReportDetailsLength,
      multiline: true,
      allowEmpty: true,
    })
  return { reason: obj.reason, details }
}

/**
 * @param {unknown} input
 * @param {typeof DEFAULT_GALLERY_LIMITS} [limits]
 */
export function validateModerationRequest(input, limits = DEFAULT_GALLERY_LIMITS) {
  assertBoundedJsonValue(input, limits.maxModerationRequestBytes, 'Moderation request')
  const obj = expectStrictObject(input, ['action', 'note'], 'moderation')
  if (typeof obj.action !== 'string' || !MODERATION_ACTION_SET.has(obj.action)) {
    throw failValidation(`moderation.action must be one of: ${MODERATION_ACTIONS.join(', ')}.`)
  }
  const note = obj.note === undefined
    ? ''
    : expectSafeString(obj.note, 'moderation.note', {
      max: limits.maxModerationNoteLength,
      multiline: true,
      allowEmpty: true,
    })
  return { action: obj.action, note }
}

/**
 * @param {unknown} input
 * @param {typeof DEFAULT_GALLERY_LIMITS} [limits]
 */
export function validateResolveReportRequest(input, limits = DEFAULT_GALLERY_LIMITS) {
  assertBoundedJsonValue(input, limits.maxModerationRequestBytes, 'Report resolution request')
  const obj = expectStrictObject(input, ['resolution', 'itemAction', 'note'], 'resolve')
  if (obj.resolution !== 'dismissed' && obj.resolution !== 'actioned') {
    throw failValidation('resolve.resolution must be "dismissed" or "actioned".')
  }
  let itemAction
  if (obj.itemAction !== undefined && obj.itemAction !== null) {
    if (typeof obj.itemAction !== 'string' || !MODERATION_ACTION_SET.has(obj.itemAction)) {
      throw failValidation(`resolve.itemAction must be one of: ${MODERATION_ACTIONS.join(', ')}.`)
    }
    itemAction = obj.itemAction
  }
  const note = obj.note === undefined
    ? ''
    : expectSafeString(obj.note, 'resolve.note', {
      max: limits.maxModerationNoteLength,
      multiline: true,
      allowEmpty: true,
    })
  return { resolution: obj.resolution, itemAction, note }
}

/**
 * @param {URLSearchParams} params
 * @param {typeof DEFAULT_GALLERY_LIMITS} [limits]
 */
export function parseListItemsQuery(params, limits = DEFAULT_GALLERY_LIMITS) {
  const kind = params.get('kind')
  if (kind !== null && kind !== '' && !KIND_SET.has(kind)) {
    throw failValidation('Query parameter "kind" must be "map" or "trait".')
  }
  const status = params.get('status')
  if (status !== null && status !== '' && !STATUS_SET.has(status)) {
    throw failValidation(`Query parameter "status" must be one of: ${GALLERY_STATUSES.join(', ')}.`)
  }
  const sort = params.get('sort') ?? 'newest'
  if (sort !== 'newest' && sort !== 'oldest' && sort !== 'title') {
    throw failValidation('Query parameter "sort" must be "newest", "oldest", or "title".')
  }
  const qRaw = params.get('q') ?? ''
  const q = expectSafeString(qRaw, 'query.q', { max: 80, allowEmpty: true })
  const tagRaw = params.get('tag')
  let tag
  if (tagRaw !== null && tagRaw !== '') {
    tag = expectSafeString(tagRaw, 'query.tag', { max: limits.maxTagLength }).toLowerCase()
    if (!TAG_RE.test(tag)) {
      throw failValidation('Query parameter "tag" is invalid.')
    }
  }
  const ownerRaw = params.get('owner')
  const owner = ownerRaw && ownerRaw.trim().length > 0
    ? expectSafeString(ownerRaw, 'query.owner', { max: 64 })
    : undefined

  return {
    kind: kind || undefined,
    status: status || undefined,
    sort,
    q: q.toLowerCase(),
    tag,
    owner,
    limit: parsePageLimit(params.get('limit'), limits),
    offset: parseCursor(params.get('cursor')),
  }
}

/**
 * @param {URLSearchParams} params
 * @param {typeof DEFAULT_GALLERY_LIMITS} [limits]
 */
export function parseListReportsQuery(params, limits = DEFAULT_GALLERY_LIMITS) {
  const status = params.get('status')
  if (status !== null && status !== '' && !REPORT_STATUS_SET.has(status)) {
    throw failValidation(`Query parameter "status" must be one of: ${REPORT_STATUSES.join(', ')}.`)
  }
  return {
    status: status || undefined,
    limit: parsePageLimit(params.get('limit'), limits),
    offset: parseCursor(params.get('cursor')),
  }
}

/**
 * @param {string | null} raw
 * @param {typeof DEFAULT_GALLERY_LIMITS} limits
 */
export function parsePageLimit(raw, limits = DEFAULT_GALLERY_LIMITS) {
  if (raw === null || raw === '') return limits.defaultPageLimit
  if (!/^\d{1,4}$/.test(raw)) throw failValidation('Query parameter "limit" must be a positive integer.')
  const num = Number.parseInt(raw, 10)
  if (num < 1 || num > limits.maxPageLimit) {
    throw failValidation(`Query parameter "limit" must be between 1 and ${limits.maxPageLimit}.`)
  }
  return num
}

/**
 * @param {string | null} raw
 * @returns {number}
 */
export function parseCursor(raw) {
  if (raw === null || raw === '') return 0
  if (raw.length > 32 || !/^[A-Za-z0-9_-]+$/.test(raw)) {
    throw failValidation('Query parameter "cursor" is malformed.')
  }
  let decoded
  try {
    decoded = Buffer.from(raw, 'base64url').toString('utf8')
  } catch {
    throw failValidation('Query parameter "cursor" is malformed.')
  }
  const match = /^o:(\d{1,7})$/.exec(decoded)
  if (!match) throw failValidation('Query parameter "cursor" is malformed.')
  return Number.parseInt(match[1], 10)
}

/**
 * @param {number} offset
 * @returns {string}
 */
export function encodeCursor(offset) {
  return Buffer.from(`o:${offset}`, 'utf8').toString('base64url')
}
