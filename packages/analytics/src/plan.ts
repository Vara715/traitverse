import type { Configuration } from '../../schema/src/index'
import type {
  ExperimentJob,
  ExperimentPlan,
  ExperimentPlanRequest,
  StartAssignment,
} from './types'

export const MAX_SEED = 4294967295
export const MAX_PLAN_SEEDS = 100000
export const MAX_PLAN_RUNS = 100000

function validateSeed(value: number, context: string): number {
  if (!Number.isInteger(value) || value < 0 || value > MAX_SEED) {
    throw new Error(`${context} must be a whole number from 0 to ${MAX_SEED}; received ${String(value)}.`)
  }
  return value
}

function parseRangeToken(value: string): readonly number[] | null {
  const match = /^(\d+)-(\d+)$/.exec(value)
  if (!match) return null
  const start = validateSeed(Number(match[1]), 'Seed range start')
  const end = validateSeed(Number(match[2]), 'Seed range end')
  if (start > end) {
    throw new Error(`Seed range start ${start} must not exceed range end ${end}.`)
  }
  if (end - start + 1 > MAX_PLAN_SEEDS) {
    throw new Error(`Seed range expands beyond the maximum of ${MAX_PLAN_SEEDS} seeds.`)
  }
  const out: number[] = []
  for (let current = start; current <= end; current += 1) out.push(current)
  return out
}

export function parseSeedSet(input: readonly number[] | string): number[] {
  const values: number[] = []
  if (typeof input === 'string') {
    const parts = input
      .split(/[\s,;]+/)
      .map(part => part.trim())
      .filter(part => part.length > 0)
    for (const part of parts) {
      if (part.startsWith('-')) {
        throw new Error(`Seed must be a whole number from 0 to ${MAX_SEED}; received "${part}".`)
      }
      const range = parseRangeToken(part)
      if (range) {
        values.push(...range)
        continue
      }
      if (!/^\d+$/.test(part)) {
        throw new Error(`Invalid seed part "${part}". Use whole numbers, comma/space lists, or inclusive ranges like 10-20.`)
      }
      values.push(validateSeed(Number(part), 'Seed'))
    }
  } else {
    for (const value of input) {
      values.push(validateSeed(value, 'Seed'))
    }
  }
  if (values.length === 0) {
    throw new Error('At least one seed is required.')
  }
  if (values.length > MAX_PLAN_SEEDS) {
    throw new Error(`Seed set cannot exceed ${MAX_PLAN_SEEDS} values.`)
  }
  const seen = new Set<number>()
  const unique: number[] = []
  for (const value of values) {
    if (seen.has(value)) continue
    seen.add(value)
    unique.push(value)
  }
  return unique
}

export function resolveRotations(
  rotations: number | readonly number[] | null | undefined,
  rotationCount: number | null | undefined,
  startCount: number,
): number[] {
  if (!Number.isInteger(startCount) || startCount < 2) {
    throw new Error('Start rotation requires at least two start slots.')
  }
  const all = Array.from({ length: startCount }, (_, index) => index)
  if (typeof rotations === 'number') {
    if (!Number.isInteger(rotations) || rotations < 1 || rotations > startCount) {
      throw new Error(`Rotation count must be a whole number from 1 to ${startCount}.`)
    }
    return all.slice(0, rotations)
  }
  if (Array.isArray(rotations)) {
    if (rotations.length === 0) {
      throw new Error('At least one rotation is required.')
    }
    const seen = new Set<number>()
    const out: number[] = []
    for (const rotation of rotations) {
      if (!Number.isInteger(rotation) || rotation < 0 || rotation >= startCount) {
        throw new Error(`Rotation must be a whole number from 0 to ${startCount - 1}; received ${String(rotation)}.`)
      }
      if (seen.has(rotation)) continue
      seen.add(rotation)
      out.push(rotation)
    }
    return out
  }
  if (rotationCount !== null && rotationCount !== undefined) {
    if (!Number.isInteger(rotationCount) || rotationCount < 1 || rotationCount > startCount) {
      throw new Error(`Rotation count must be a whole number from 1 to ${startCount}.`)
    }
    return all.slice(0, rotationCount)
  }
  return all
}

export function createStartAssignments(config: Configuration, rotation: number): StartAssignment[] {
  const starts = config.scenario.starts
  const startCount = starts.length
  if (!Number.isInteger(rotation) || rotation < 0 || rotation >= startCount) {
    throw new Error(`Rotation must be a whole number from 0 to ${startCount - 1}; received ${String(rotation)}.`)
  }
  if (starts.length !== config.characters.length) {
    throw new Error(`Expected one scenario start per character (${config.characters.length}); received ${starts.length}.`)
  }
  const baselineByTemplate = new Map<string, number>()
  for (let index = 0; index < starts.length; index += 1) {
    const start = starts[index]
    if (!start) continue
    if (baselineByTemplate.has(start.templateId)) {
      throw new Error(`Duplicate scenario start for character "${start.templateId}".`)
    }
    baselineByTemplate.set(start.templateId, index)
  }
  const assignments: StartAssignment[] = []
  for (const character of config.characters) {
    const baselineStartIndex = baselineByTemplate.get(character.id)
    if (baselineStartIndex === undefined) {
      throw new Error(`Character "${character.id}" has no matching scenario start.`)
    }
    const slot = (baselineStartIndex + rotation) % startCount
    const targetStart = starts[slot]
    if (!targetStart) {
      throw new Error(`Missing scenario start slot ${slot}.`)
    }
    assignments.push({
      templateId: character.id,
      agentId: `agent:${character.id}`,
      name: character.name,
      color: character.color,
      startIndex: slot,
      slot,
      baselineStartIndex,
      baselineTemplateId: targetStart.templateId,
      position: { x: targetStart.position.x, y: targetStart.position.y },
    })
  }
  assignments.sort((a, b) => (a.startIndex !== b.startIndex ? a.startIndex - b.startIndex : a.templateId.localeCompare(b.templateId)))
  return assignments
}

export function applyStartRotation(config: Configuration, rotation: number): Configuration {
  const assignments = createStartAssignments(config, rotation)
  if (assignments.length !== config.scenario.starts.length) {
    throw new Error('Each scenario start must map to exactly one character.')
  }
  const starts = assignments.map(assignment => ({
    templateId: assignment.templateId,
    position: { x: assignment.position.x, y: assignment.position.y },
  }))
  return {
    ...config,
    scenario: {
      ...config.scenario,
      starts,
    },
  }
}

export function buildExperimentPlan(request: ExperimentPlanRequest): ExperimentPlan {
  const { config } = request
  const settings = config.runtime?.v3
  const round = settings?.experiments?.tournament ? settings.tournament?.round : undefined
  const seedSet = parseSeedSet(request.seeds)
  const startCount = config.scenario.starts.length
  const rotations = resolveRotations(request.rotations, request.rotationCount, startCount)
  const totalRuns = seedSet.length * rotations.length
  if (totalRuns > MAX_PLAN_RUNS) {
    throw new Error(`Experiment plan would create ${totalRuns} runs, exceeding the maximum of ${MAX_PLAN_RUNS}.`)
  }
  const runs: ExperimentJob[] = []
  let index = 0
  for (const seed of seedSet) {
    for (const rotation of rotations) {
      const startAssignments = createStartAssignments(config, rotation)
      const jobConfig: Configuration = {
        ...config,
        seed,
        scenario: {
          ...config.scenario,
          starts: startAssignments.map(assignment => ({
            templateId: assignment.templateId,
            position: { x: assignment.position.x, y: assignment.position.y },
          })),
        },
      }
      const runId = `run:exp-${round === undefined ? '' : 'round' + round + '-'}${String(index).padStart(4, '0')}-s${seed}-r${rotation}`
      runs.push({ index, runId, seed, rotation, startAssignments, config: jobConfig })
      index += 1
    }
  }
  return {
    scenarioId: config.scenario.id,
    scenarioName: config.scenario.name,
    seedSet,
    rotations,
    startCount,
    runCount: runs.length,
    runs,
  }
}

export function generateSeedSequence(startSeed: number, count: number): number[] {
  const start = validateSeed(startSeed, 'Start seed')
  if (!Number.isInteger(count) || count < 1 || count > MAX_PLAN_SEEDS) {
    throw new Error(`Seed count must be a whole number from 1 to ${MAX_PLAN_SEEDS}; received ${String(count)}.`)
  }
  const end = start + count - 1
  if (end > MAX_SEED) {
    throw new Error(`Seed sequence [${start}..${end}] exceeds maximum seed ${MAX_SEED}.`)
  }
  return Array.from({ length: count }, (_, offset) => start + offset)
}

export const createExperimentPlan = buildExperimentPlan
export const parseSeeds = parseSeedSet
export const rotateStartAssignments = createStartAssignments
