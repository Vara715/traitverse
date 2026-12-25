import { describe, expect, it } from 'vitest'
import { loadObstacleCourseBundle } from '../catalog/loader'
import { validateConfigurationData } from '../validation/scenario'
import { validateMapDefinitionData } from '../validation/map'
import {
  GENERATION_TEMPLATE_IDS,
  createKnownValidFallback,
  generateSeededCourse,
} from './index'

describe('seeded course generation', () => {
  it('generates deterministic valid courses with full content features', () => {
    const first = generateSeededCourse({ seed: 20261220 })
    const second = generateSeededCourse({ seed: 20261220 })
    expect(first.ok).toBe(true)
    expect(second.ok).toBe(true)
    if (!first.ok || !second.ok) return
    expect(first.usedFallback).toBe(false)
    expect(first.fingerprint).toBe(second.fingerprint)
    expect(first.attempts).toBeGreaterThanOrEqual(1)
    expect(first.config).toEqual(first.configuration)
    expect(first.map.objects.some(object => object.kind === 'goal')).toBe(true)
    expect(first.map.objects.some(object => object.kind === 'checkpoint')).toBe(true)
    expect(first.map.objects.some(object => object.kind === 'resource')).toBe(true)
    expect(first.configuration.actions.some(action => action.id.startsWith('collect_resource_'))).toBe(true)
    expect(first.configuration.scenario.objectives.length).toBeGreaterThanOrEqual(1)
    expect(first.map.routes.length).toBeGreaterThanOrEqual(1)
    expect(loadObstacleCourseBundle(first.map, first.configuration, first.ruleset).ok).toBe(true)
    expect(validateConfigurationData(first.configuration, { ruleset: first.ruleset }).ok).toBe(true)
    expect(validateMapDefinitionData(first.map).ok).toBe(true)
  })

  it('supports every template and participant count with seeded variation', () => {
    const fingerprints = new Set<string>()
    for (const template of GENERATION_TEMPLATE_IDS) {
      for (const participantCount of [2, 6, 10]) {
        const result = generateSeededCourse({ seed: 42, participantCount, template })
        expect(result.ok).toBe(true)
        if (!result.ok) continue
        expect(result.usedFallback).toBe(false)
        expect(result.templateId).toBe(template)
        expect(result.map.defaultSpawnSlots).toHaveLength(participantCount)
        expect(result.map.defaultSpawnSlots.length + result.map.extraSpawnSlots.length).toBe(10)
        expect(result.configuration.characters).toHaveLength(participantCount)
        expect(result.configuration.scenario.starts).toHaveLength(participantCount)
        fingerprints.add(result.fingerprint)
      }
    }
    expect(fingerprints.size).toBeGreaterThanOrEqual(3)
  })

  it('uses the known valid fallback after exhausting bounded retries', () => {
    const result = generateSeededCourse({ seed: 7, width: 12, height: 12, maxAttempts: 2 })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.usedFallback).toBe(true)
    expect(result.attempts).toBe(2)
    expect(result.history).toHaveLength(2)
    expect(result.history.every(attempt => !attempt.ok)).toBe(true)
    expect(result.fallbackReason).toContain('fallback')
    expect(result.map.id).toBe('obstacle-course')
    expect(validateConfigurationData(result.configuration, { ruleset: result.ruleset }).ok).toBe(true)
    expect(validateMapDefinitionData(result.map).ok).toBe(true)
  })

  it('can fall back without spending attempts and report invalid inputs', () => {
    const zeroBudget = generateSeededCourse({ seed: 9, maxAttempts: 0, fallbackOnExhaustion: true })
    expect(zeroBudget.ok).toBe(true)
    if (zeroBudget.ok) {
      expect(zeroBudget.usedFallback).toBe(true)
      expect(zeroBudget.attempts).toBe(0)
    }

    const failure = generateSeededCourse({ seed: 7, width: 12, height: 12, maxAttempts: 2, fallbackOnExhaustion: false })
    expect(failure.ok).toBe(false)
    if (!failure.ok) {
      expect(failure.attempts).toBe(2)
      expect(failure.errors.length).toBeGreaterThan(0)
      expect(failure.history).toHaveLength(2)
    }

    const invalidCount = generateSeededCourse({ seed: 1, participantCount: 11 })
    expect(invalidCount.ok).toBe(false)
    if (!invalidCount.ok) {
      expect(invalidCount.errors.some(issue => issue.code === 'invalidParticipantCount')).toBe(true)
    }
    const invalidTemplate = generateSeededCourse({ seed: 1, template: 'unknown' as never })
    expect(invalidTemplate.ok).toBe(false)
  })

  it('provides a valid curated fallback for all participant counts', () => {
    for (const count of [2, 5, 10]) {
      const fallback = createKnownValidFallback(123, count)
      expect(fallback.ok).toBe(true)
      if (!fallback.ok) continue
      expect(fallback.configuration.seed).toBe(123)
      expect(fallback.configuration.characters).toHaveLength(count)
      expect(validateConfigurationData(fallback.configuration, { ruleset: fallback.ruleset }).ok).toBe(true)
      expect(validateMapDefinitionData(fallback.map).ok).toBe(true)
    }
  })
})
