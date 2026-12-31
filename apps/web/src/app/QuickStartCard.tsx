import { SetupContext, withRules } from './launch'
import { BUILTIN_TRAITS, resolveCharacterCapabilities } from '@traitverse/content/characters/index'
import { SPEED_MULTIPLIERS, isSpeedMultiplier, type SpeedMultiplier } from '../worker/scheduler'
import { BuildLibrary } from '../setup/BuildLibrary'
import { CharacterPreview } from '../setup/CharacterCard'
import { checkBuild, copyCharacter, createBuild, type CharacterBuild } from '../setup/workshopBuilds'
import '../setup/workshop.css'
import type { SetupRulesOverrides } from '../setup/SetupRulesPanel'
import { getCuratedScenario, SCENARIO_EXTENSIONS_BY_ID } from '@traitverse/content/catalog/index'
import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { CharacterTemplateSchema, LIMITS } from '@traitverse/schema/index'
import type { CharacterTemplate, Configuration, TraitDefinition } from '@traitverse/schema/index'
import type { CapabilityConfig, TraitBudgetMode } from '@traitverse/content/characters/index'
import {
  COURSE_TEMPLATE_SETS,
  DEFAULT_OBSTACLE_SEED,
  formatSimTime,
  getQuickStartConfiguration,
  getTemplateSet,
  parseSeedInput,
} from './courseCatalog'
import type { CourseTemplateSetId } from './courseCatalog'
import { SettingsPanel } from '../settings/SettingsPanel'
import { ScenarioBrowser, getScenario, scenarioRoster } from '../setup/ScenarioBrowser'
import type { ScenarioId } from '../setup/ScenarioBrowser'
import {
  BASE_TRAITS,
  DEFAULT_TRAIT_BUDGET,
  MAX_ROSTER,
  MIN_ROSTER,
  ROSTER_POOL,
  balancedCharacter,
  resolveTeams,
  buildCustomCharacter,
  buildSetupConfiguration,
  deriveCapabilitySpreads,
  deriveFairnessIndicators,
  fitCharacterToBudget,
  makeBalancedTraitMix,
  pruneCapabilityConfig,
  resolveTraitCatalog,
  type CustomCharacterDraft,
} from '../setup/setupModel'
import { FairnessIndicators } from '../setup/FairnessIndicators'
import { RosterEditor } from '../setup/RosterEditor'
import { TraitEditor } from '../setup/TraitEditor'
import { CustomTraitBuilder } from '../setup/CustomTraitBuilder'
import {
  CapabilitySettingsPanel,
  INITIAL_CAPABILITY_EDITOR,
} from '../setup/CapabilitySettingsPanel'
import type { CapabilityEditorState } from '../setup/CapabilitySettingsPanel'
import { recordLaunchContext } from '../setup/launchContext'
import { ShowdownWorkshop } from './showdown/index'
import { consumeShowdownLaunch, peekShowdownLaunch } from './showdown/pendingLaunch'
import {
  buildShowdownFromState,
  createDefaultShowdownSetup,
  showdownSetupLabel,
} from './showdown/showdownModel'
import type { ShowdownSetupState } from './showdown/showdownModel'

export interface QuickStartCardProps {
  readonly onLaunch: (payload: {
    readonly config: Configuration
    readonly templateSetLabel: string
    readonly autoResume: boolean
    readonly initialSpeed?: SpeedMultiplier
  }) => void
}

function cloneCharacter(character: CharacterTemplate): CharacterTemplate {
  return {
    id: character.id,
    name: character.name,
    color: character.color,
    traits: character.traits.map((entry) => ({ ...entry })),
  }
}

function sameTraits(a: CharacterTemplate['traits'], b: CharacterTemplate['traits']): boolean {
  if (a.length !== b.length) return false
  const aMap = new Map(a.map((entry) => [entry.traitId, entry.intensity]))
  if (aMap.size !== b.length) return false
  return b.every((entry) => {
    const value = aMap.get(entry.traitId)
    return value !== undefined && Math.abs(value - entry.intensity) <= 1e-9
  })
}

function sameRoster(a: readonly CharacterTemplate[], b: readonly CharacterTemplate[]): boolean {
  return a.length === b.length && a.every((character, index) => {
    const other = b[index]
    return other !== undefined
      && character.id === other.id
      && character.name === other.name
      && character.color === other.color
      && sameTraits(character.traits, other.traits)
  })
}

function buildCapabilityConfig(
  state: CapabilityEditorState,
  characterIds: readonly string[],
): CapabilityConfig {
  if (state.mode === 'equal') {
    return { mode: 'equal', shared: state.shared }
  }
  const configured: CapabilityConfig = {
    mode: 'configured',
    shared: state.shared,
    perCharacter: state.perCharacter,
  }
  return pruneCapabilityConfig(configured, characterIds) ?? configured
}

export function QuickStartCard({ onLaunch }: QuickStartCardProps) {
  const setup = useContext(SetupContext)
  const initialDraft = setup?.draft ?? null
  const [rules, setRules] = useState<SetupRulesOverrides | undefined>(
    setup?.initialScenarioId ? undefined : initialDraft?.rules,
  )
  const [templateSetId, setTemplateSetId] = useState<CourseTemplateSetId>(
    initialDraft?.templateSetId ?? 'course',
  )
  const [scenarioId, setScenarioId] = useState<ScenarioId>(
    setup?.initialScenarioId ?? initialDraft?.scenarioId ?? 'obstacle-course',
  )
  const [characters, setCharacters] = useState<CharacterTemplate[]>(() =>
    initialDraft
      ? initialDraft.characters.map(cloneCharacter)
      : OBSTACLE_COURSE_CONFIGURATION_ROSTER().map(cloneCharacter))
  const [customCharacters, setCustomCharacters] = useState<CharacterTemplate[]>(() =>
    initialDraft ? initialDraft.customCharacters.map(cloneCharacter) : [])
  const [selectedCharacterId, setSelectedCharacterId] = useState<string | null>(() =>
    initialDraft?.selectedCharacterId
      ?? (initialDraft?.characters[0]?.id ?? OBSTACLE_COURSE_CONFIGURATION_ROSTER()[0]?.id ?? null))
  const [customTraits, setCustomTraits] = useState<TraitDefinition[]>(() => {
    const base = initialDraft ? [...initialDraft.customTraits] : []
    const existing = new Set(base.map((trait) => trait.id))
    for (const trait of setup?.importedTraits ?? []) {
      if (!existing.has(trait.id) && base.length + BASE_TRAITS.length < LIMITS.traits) {
        base.push(trait)
        existing.add(trait.id)
      }
    }
    return base
  })
  const [rosterCustomized, setRosterCustomized] = useState<boolean>(
    initialDraft?.rosterCustomized ?? false,
  )
  const importedTraits = setup?.importedTraits
  const [prevImportedTraits, setPrevImportedTraits] = useState(importedTraits)
  if (importedTraits !== prevImportedTraits) {
    setPrevImportedTraits(importedTraits)
    if (importedTraits && importedTraits.length > 0) {
      const existing = new Set(customTraits.map((trait) => trait.id))
      const additions = importedTraits.filter((trait) => !existing.has(trait.id))
        .slice(0, Math.max(0, LIMITS.traits - BASE_TRAITS.length - customTraits.length))
      if (additions.length > 0) {
        setCustomTraits([...customTraits, ...additions])
        setRosterCustomized(true)
      }
    }
  }
  const [budgetMode, setBudgetMode] = useState<TraitBudgetMode>(
    setup?.initialScenarioId === 'custom-sandbox' ? { mode: 'unrestricted' }
      : initialDraft?.budgetMode ?? { mode: 'unrestricted' },
  )
  const [randomizeOrder, setRandomizeOrder] = useState(initialDraft?.randomizeOrder ?? false)
  const [capabilityState, setCapabilityState] = useState<CapabilityEditorState>(
    initialDraft?.capabilityState ?? INITIAL_CAPABILITY_EDITOR,
  )
  const [seedText, setSeedText] = useState(initialDraft?.seedText ?? String(DEFAULT_OBSTACLE_SEED))
  const [autoResume, setAutoResume] = useState(initialDraft?.autoResume ?? true)
  const [initialSpeed, setInitialSpeed] = useState<SpeedMultiplier>(initialDraft?.initialSpeed ?? 1)
  const [teamAssignments, setTeamAssignments] = useState<Readonly<Record<string, string>>>(initialDraft?.teamAssignments ?? {})
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [launchMessage, setLaunchMessage] = useState<string | null>(null)
  const [showdownState, setShowdownState] = useState<ShowdownSetupState | null>(() => {
    const pending = peekShowdownLaunch()
    if (!pending) return null
    if (!pending.autoLaunch) return pending.state
    return buildShowdownFromState(pending.state).ok ? null : pending.state
  })

  const showdownCheckedRef = useRef(false)
  useEffect(() => {
    if (showdownCheckedRef.current) return
    showdownCheckedRef.current = true
    const pending = consumeShowdownLaunch()
    if (!pending || !pending.autoLaunch) return
    const built = buildShowdownFromState(pending.state)
    if (!built.ok) return
    const launch = setup?.launch ?? onLaunch
    launch({
      config: built.config,
      templateSetLabel: showdownSetupLabel(pending.state),
      autoResume: true,
      initialSpeed: pending.initialSpeed,
    })
  }, [setup, onLaunch])

  const setDraft = setup?.setDraft
  useEffect(() => {
    if (!setDraft) return
    setDraft({
      templateSetId,
      scenarioId,
      characters,
      customCharacters,
      selectedCharacterId,
      customTraits,
      rosterCustomized,
      budgetMode,
      randomizeOrder,
      capabilityState,
      seedText,
      autoResume,
      initialSpeed,
      teamAssignments,
      rules,
    })
  }, [
    setDraft,
    templateSetId,
    scenarioId,
    characters,
    customCharacters,
    selectedCharacterId,
    customTraits,
    rosterCustomized,
    budgetMode,
    randomizeOrder,
    capabilityState,
    seedText,
    autoResume,
    initialSpeed,
    teamAssignments,
    rules,
  ])

  const rosterPool = useMemo(() => {
    const seen = new Set(ROSTER_POOL.map((character) => character.id))
    const pool = [...ROSTER_POOL, ...customCharacters.filter((character) => !seen.has(character.id))]
    return budgetMode.mode === 'equal' ? pool.map(c => balancedCharacter(c, budgetMode.budget)) : pool
  }, [customCharacters, budgetMode])

  const selectedSet = getTemplateSet(templateSetId)
  const scenario = getScenario(scenarioId)
  const curated = getCuratedScenario(scenario.curatedId ?? 'obstacle-course')
  const defaults = SCENARIO_EXTENSIONS_BY_ID[scenario.modeId ?? 'obstacle-course']
  const limit = rules?.unlimited ? null : rules?.tickLimit === undefined ? scenario.tickLimit : rules.tickLimit
  const teamMode = (rules?.primaryMode ?? curated.ruleset.primaryMode) === 'teamObjective'
  const teams = resolveTeams(characters, teamAssignments, curated.ruleset.teams)
  const parsedSeed = parseSeedInput(seedText)
  const effectiveSeed = parsedSeed ?? DEFAULT_OBSTACLE_SEED

  const catalog = useMemo(() => budgetMode.mode === 'equal' ? BUILTIN_TRAITS :
    resolveTraitCatalog(customTraits), [budgetMode, customTraits])
  const customTraitIds = useMemo(
    () => new Set(customTraits.map((trait) => trait.id)),
    [customTraits],
  )
  const capabilityConfig = useMemo(
    () => buildCapabilityConfig(capabilityState, characters.map((character) => character.id)),
    [capabilityState, characters],
  )
  const fairness = useMemo(() => deriveFairnessIndicators({
    seed: parsedSeed ?? Number.NaN,
    characters,
    catalog,
    budgetMode,
    capabilityConfig,
  }), [parsedSeed, characters, catalog, budgetMode, capabilityConfig])
  const capabilitySpreads = useMemo(
    () => deriveCapabilitySpreads(characters.map((character) => character.id), capabilityConfig),
    [characters, capabilityConfig],
  )
  const activeCharacterId = selectedCharacterId && characters.some((c) => c.id === selectedCharacterId)
    ? selectedCharacterId
    : (characters[0]?.id ?? null)

  const active = characters.find(c => c.id === activeCharacterId) ?? characters[0]!
  const previewCapabilities = useMemo(() => {
    const ids = rosterPool.map(c => c.id)
    return resolveCharacterCapabilities(ids, buildCapabilityConfig(capabilityState, ids))
  }, [rosterPool, capabilityState])
  const activeValues = capabilitySpreads.capabilities[active.id]!

  const clearFeedback = () => {
    if (errorMessage) setErrorMessage(null)
    if (launchMessage) setLaunchMessage(null)
  }

  const applyRoster = (source: readonly CharacterTemplate[]) => {
    const next = source.map(cloneCharacter)
    setCharacters(next)
    setSelectedCharacterId(next[0]?.id ?? null)
    clearFeedback()
  }

  const handleTemplateSet = (id: CourseTemplateSetId) => {
    setRules(undefined)
    setTemplateSetId(id)
    setTeamAssignments({})
    if (id === 'presets') setCapabilityState(previous => ({ ...previous, mode: 'equal' }))
    setRosterCustomized(false)
    const set = getTemplateSet(id)
    applyRoster(set.characters)
    setBudgetMode(id === 'presets' ? { mode: 'equal', budget: DEFAULT_TRAIT_BUDGET } : { mode: 'unrestricted' })
    if (id === 'presets') {
      setScenarioId('preset-lab')
    } else if (scenarioId === 'preset-lab') {
      setScenarioId('obstacle-course')
    }
  }

  const handleScenarioSelect = (id: ScenarioId) => {
    setRules(undefined)
    setScenarioId(id)
    if (!rosterCustomized) {
      const next = getScenario(id)
      applyRoster(scenarioRoster(next.rosterSource))
      if (next.rosterSource === 'presets') {
        setCapabilityState(previous => ({ ...previous, mode: 'equal' }))
        setTemplateSetId('presets')
        setBudgetMode({ mode: 'equal', budget: DEFAULT_TRAIT_BUDGET })
      } else {
        setTemplateSetId('course')
        setBudgetMode({ mode: 'unrestricted' })
      }
    }
    setErrorMessage(null)
    setLaunchMessage(null)
  }

  const handleResetDefaults = () => {
    const next = getScenario(scenarioId)
    setRules(undefined)
    setCustomCharacters([])
    setCustomTraits([])
    setRosterCustomized(false)
    setCapabilityState(INITIAL_CAPABILITY_EDITOR)
    setRandomizeOrder(false)
    setTeamAssignments({})
    applyRoster(scenarioRoster(next.rosterSource))
    if (next.rosterSource === 'presets') {
      setTemplateSetId('presets')
      setBudgetMode({ mode: 'equal', budget: DEFAULT_TRAIT_BUDGET })
    } else {
      setTemplateSetId('course')
      setBudgetMode({ mode: 'unrestricted' })
    }
    setLaunchMessage('Reset roster and traits to scenario defaults.')
  }

  const handleCreateCharacter = (draft: CustomCharacterDraft) => {
    const existingIds = new Set([
      ...rosterPool.map((character) => character.id),
      ...characters.map((character) => character.id),
    ])
    const result = buildCustomCharacter(draft, existingIds, catalog)
    if (!result.ok) {
      return { ok: false, message: result.message }
    }
    const added = budgetMode.mode === 'equal'
      ? balancedCharacter(result.character, budgetMode.budget) : result.character
    setCustomCharacters((previous) => [...previous, added])
    setRosterCustomized(true)
    clearFeedback()
    if (characters.length < MAX_ROSTER) {
      setCharacters((previous) =>
        previous.some((character) => character.id === result.character.id)
          ? previous
          : [...previous, added])
      setSelectedCharacterId(result.character.id)
      return { ok: true, message: `Added "${added.name}" to the roster.` }
    }
    return {
      ok: true,
      message: `Saved "${result.character.name}" to the pool. Uncheck one agent first (max ${MAX_ROSTER}) to include it.`,
    }
  }

  const handleCreateCharacterFull = (candidate: CharacterTemplate) => {
    const existingIds = new Set([
      ...rosterPool.map((character) => character.id),
      ...characters.map((character) => character.id),
    ])
    if (existingIds.has(candidate.id)) {
      return { ok: false, message: `Character ID "${candidate.id}" already exists.` }
    }
    const parsed = CharacterTemplateSchema.safeParse(candidate)
    if (!parsed.success) {
      return { ok: false, message: parsed.error.issues[0]?.message ?? 'Invalid character configuration.' }
    }
    const added = budgetMode.mode === 'equal'
      ? balancedCharacter(parsed.data, budgetMode.budget)
      : parsed.data
    setCustomCharacters((previous) => [...previous, added])
    setRosterCustomized(true)
    clearFeedback()
    if (characters.length < MAX_ROSTER) {
      setCharacters((previous) => [...previous, added])
      setSelectedCharacterId(added.id)
      return { ok: true, message: `Added "${added.name}" to the roster.` }
    }
    return {
      ok: true,
      message: `Saved "${added.name}" to the pool. Uncheck one agent first (max ${MAX_ROSTER}) to include it.`,
    }
  }

  const handleUpdateCharacter = (
    characterId: string,
    patch: { readonly name: string; readonly color: string },
  ) => {
    const existing = characters.find((character) => character.id === characterId)
      ?? rosterPool.find((character) => character.id === characterId)
    if (!existing) {
      return { ok: false, message: 'Character not found.' }
    }
    const parsed = CharacterTemplateSchema.safeParse({
      id: existing.id,
      name: patch.name.trim(),
      color: patch.color.trim(),
      traits: existing.traits,
    })
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      return { ok: false, message: issue?.message ?? 'Invalid character name or color.' }
    }
    setCharacters((previous) =>
      previous.map((character) => (character.id === characterId ? parsed.data : character)))
    setRosterCustomized(true)
    clearFeedback()
    return { ok: true, message: `Updated "${parsed.data.name}".` }
  }

  const handleCountChange = (count: number) => {
    const target = Math.max(MIN_ROSTER, Math.min(MAX_ROSTER, Math.round(count)))
    setRosterCustomized(true)
    setCharacters((previous) => {
      if (target === previous.length) return previous
      if (target < previous.length) {
        const next = previous.slice(0, target)
        setSelectedCharacterId((selected) =>
          selected && next.some((c) => c.id === selected) ? selected : (next[0]?.id ?? null))
        return next
      }
      const next = [...previous]
      const included = new Set(next.map((character) => character.id))
      for (const candidate of rosterPool) {
        if (next.length >= target) break
        if (included.has(candidate.id)) continue
        const candidateCopy = cloneCharacter(candidate)
        const copy = budgetMode.mode === 'equal'
          ? fitCharacterToBudget(candidateCopy, budgetMode.budget)
          : candidateCopy
        next.push(copy)
        included.add(candidate.id)
      }
      setSelectedCharacterId((selected) => selected ?? next[0]?.id ?? null)
      return next
    })
    clearFeedback()
  }

  const handleToggleCharacter = (characterId: string, checked: boolean) => {
    setRosterCustomized(true)
    setCharacters((previous) => {
      if (checked) {
        if (previous.length >= MAX_ROSTER) return previous
        if (previous.some((character) => character.id === characterId)) return previous
        const candidate = rosterPool.find((character) => character.id === characterId)
        if (!candidate) return previous
        const candidateCopy = cloneCharacter(candidate)
        const copy = budgetMode.mode === 'equal'
          ? fitCharacterToBudget(candidateCopy, budgetMode.budget)
          : candidateCopy
        return [...previous, copy]
      }
      if (previous.length <= MIN_ROSTER) return previous
      const next = previous.filter((character) => character.id !== characterId)
      setSelectedCharacterId((selected) =>
        selected === characterId ? (next[0]?.id ?? null) : selected)
      return next
    })
    clearFeedback()
  }

  const handleChangeCharacter = (updated: CharacterTemplate) => {
    setRosterCustomized(true)
    setCharacters((previous) =>
      previous.map((character) => character.id === updated.id ? updated : character))
    clearFeedback()
  }

  const handleAddTrait = (trait: TraitDefinition) => {
    setRosterCustomized(true)
    setCustomTraits((previous) =>
      previous.some((existing) => existing.id === trait.id) ? previous : [...previous, trait])
    setCharacters((previous) => previous.map((character) => {
      if (character.id !== activeCharacterId) return character
      if (character.traits.some((entry) => entry.traitId === trait.id)) return character
      const next: CharacterTemplate = {
        ...character,
        traits: [...character.traits, { traitId: trait.id, intensity: 0.25 }],
      }
      return budgetMode.mode === 'equal'
        ? fitCharacterToBudget(next, budgetMode.budget)
        : next
    }))
    clearFeedback()
  }

  const handleRemoveCustomTrait = (traitId: string) => {
    setRosterCustomized(true)
    setCustomTraits((previous) => previous.filter((trait) => trait.id !== traitId))
    const fallbackTraitId = catalog.find((trait) => trait.id !== traitId)?.id
    const removeTrait = (character: CharacterTemplate) => {
      if (!character.traits.some((entry) => entry.traitId === traitId)) return character
      const remaining = character.traits.filter((entry) => entry.traitId !== traitId)
      let next: CharacterTemplate = { ...character, traits: remaining }
      if (remaining.length === 0 && fallbackTraitId) {
        next = { ...character, traits: [{ traitId: fallbackTraitId, intensity: 0.5 }] }
      }
      return budgetMode.mode === 'equal' && next.traits.length > 0
        ? fitCharacterToBudget(next, budgetMode.budget)
        : next
    }
    setCharacters(previous => previous.map(removeTrait))
    setCustomCharacters(previous => previous.map(removeTrait))
    clearFeedback()
  }

  const handleApplySeededMix = (scope: 'selected' | 'all') => {
    setRosterCustomized(true)
    setCharacters((previous) => previous.map((character, index) => {
      if (scope === 'selected' && character.id !== activeCharacterId) return character
      const localSeed = (effectiveSeed + index * 101) >>> 0
      return makeBalancedTraitMix(character, catalog, budgetMode, localSeed)
    }))
    clearFeedback()
  }

  const handleBudgetModeChange = (nextMode: TraitBudgetMode) => {
    if (nextMode.mode === 'equal' && characters.some(c => c.traits.some(t => customTraitIds.has(t.traitId)))) {
      setErrorMessage('Save your builds and remove custom traits from active characters before switching to Balanced.')
      return
    }
    setRosterCustomized(true)
    setBudgetMode(nextMode)
    if (nextMode.mode === 'equal') {
      setCapabilityState(previous => ({ ...previous, mode: 'equal' }))
      setCharacters(previous => previous.map(c => balancedCharacter(c, nextMode.budget)))
    }
    clearFeedback()
  }

  const handleCopy = (build: CharacterBuild) => {
    if (characters.length >= MAX_ROSTER) throw new Error('The roster is full.')
    const additions = checkBuild(build, budgetMode, activeValues, catalog)
    const copy = copyCharacter(build.character, rosterPool)
    if (additions.length) setCustomTraits(previous => [...previous, ...additions])
    setCustomCharacters(previous => [...previous, copy])
    setCharacters(previous => [...previous, copy])
    if (budgetMode.mode === 'unrestricted') {
      setCapabilityState(previous => ({
        ...previous, mode: 'configured',
        perCharacter: { ...previous.perCharacter, [copy.id]: build.capabilities },
      }))
    }
    setSelectedCharacterId(copy.id)
    setRosterCustomized(true)
    clearFeedback()
    return `Added ${copy.name} to the roster.`
  }

  const resetCharacter = () => {
    const original = rosterPool.find(c => c.id === active.id)
    if (original) handleChangeCharacter(original)
    setCapabilityState(previous => {
      const perCharacter = { ...previous.perCharacter }
      delete perCharacter[active.id]
      return { ...previous, perCharacter }
    })
  }

  const handleQuickStart = (lab = false) => {
    const seed = parseSeedInput(seedText)
    if (seed === null) {
      setErrorMessage('Enter a whole-number seed between 0 and 4294967295.')
      setLaunchMessage(null)
      return
    }
    const selectedSetNow = getTemplateSet(templateSetId)
    const pristineTemplateSet = sameRoster(characters, selectedSetNow.characters)
      && customTraits.length === 0
      && !randomizeOrder
      ? templateSetId
      : null
    const result = buildSetupConfiguration({
      scenarioId,
      seed,
      characters,
      customTraits,
      budgetMode,
      randomizeOrder,
      capabilityConfig,
      pristineTemplateSet,
      ...(teamMode ? { teamAssignments } : {}),
      rulesOverrides: rules,
    })
    if (!result.ok) {
      setErrorMessage(result.message)
      setLaunchMessage(null)
      return
    }
    setErrorMessage(null)
    setLaunchMessage(null)
    let config: Configuration
    try {
      config = withRules(result.config, result.ruleset, result.extensions)
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Invalid scenario rules.')
      return
    }
    if (lab && setup?.openLab) {
      setup.openLab(config)
      return
    }
    recordLaunchContext({
      primaryMode: result.ruleset?.primaryMode ?? scenario.primaryRankingMode,
      tiePolicy: result.ruleset?.endConditions.tiePolicy,
      unlimitedPolicy: result.extensions?.unlimitedRunPolicy,
      recoveryEnabled: result.ruleset?.recoveryPolicy.enabled,
      teamStrategyId: result.extensions?.teamStrategies[0]?.strategyId,
      longDurationEnabled: result.extensions?.longDuration.enabled,
      customEmergenceEnabled: result.extensions?.customEmergenceRules.some(r => r.enabled),
      characterIds: result.config.characters.map((character) => character.id),
      capabilitiesByCharacterId: result.capabilitiesByCharacterId,
      capabilityConfig,
      capabilityMode: capabilityState.mode,
      customTraitIds: customTraits.map((trait) => trait.id),
      budgetMode,
      fairness,
      scenarioName: scenario.name,
    })
    const launch = setup?.launch ?? onLaunch
    launch({ config, templateSetLabel: result.templateSetLabel, autoResume, initialSpeed })
  }

  const handleOneClickDemo = () => {
    const result = getQuickStartConfiguration('course', DEFAULT_OBSTACLE_SEED)
    if (!result.ok) {
      setErrorMessage(result.message)
      return
    }
    const demoCharacters = result.templateSet.characters.map(cloneCharacter)
    setErrorMessage(null)
    setLaunchMessage(null)
    const ids = result.config.characters.map((character) => character.id)
    const capabilities = deriveCapabilitySpreads(ids, { mode: 'equal' })
    const catalogForDemo = resolveTraitCatalog([])
    const fairnessForDemo = deriveFairnessIndicators({
      seed: DEFAULT_OBSTACLE_SEED,
      characters: demoCharacters,
      catalog: catalogForDemo,
      budgetMode: { mode: 'unrestricted' },
      capabilityConfig: { mode: 'equal' },
    })
    recordLaunchContext({
      characterIds: ids,
      capabilitiesByCharacterId: capabilities.capabilities,
      capabilityConfig: { mode: 'equal' },
      capabilityMode: 'equal',
      customTraitIds: [],
      budgetMode: { mode: 'unrestricted' },
      fairness: fairnessForDemo,
      scenarioName: getScenario('obstacle-course').name,
    })
    const demo = { config: result.config, templateSetLabel: result.templateSet.label, autoResume: true }
    if (setup) setup.launch(demo, true)
    else onLaunch(demo)
  }

  const capabilityPercent = (value: number) => `${Math.round(value * 100)}%`

  if (showdownState) {
    return (
      <div className="mt-8 space-y-3">
        <button
          type="button"
          className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50"
          onClick={() => setShowdownState(null)}
        >
          Back to standard setup
        </button>
        <ShowdownWorkshop
          initialState={showdownState}
          importedTraits={setup?.importedTraits}
          onLaunch={(payload) => {
            setShowdownState(null)
            const launch = setup?.launch ?? onLaunch
            launch({
              config: payload.config,
              templateSetLabel: payload.templateSetLabel,
              autoResume: payload.autoResume,
              ...(payload.initialSpeed !== undefined ? { initialSpeed: payload.initialSpeed } : {}),
            })
          }}
        />
      </div>
    )
  }

  return (
    <section
      aria-labelledby="quick-start-heading"
      className="mt-8 overflow-hidden rounded-2xl border border-teal-800/25 bg-white shadow-xs"
    >
      <div className="border-b border-stone-200 bg-teal-950/[0.03] px-4 py-5 sm:px-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-2xl">
            <p className="text-xs font-semibold uppercase tracking-wider text-teal-800">
              Prepare your run
            </p>
            <h2 id="quick-start-heading" className="mt-1 font-serif text-3xl tracking-tight text-stone-900">
              {scenario.name}
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-stone-600">
              {scenario.description}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowdownState(createDefaultShowdownSetup())}
              className="rounded-xl border border-teal-800 bg-teal-50 px-4 py-3 text-sm font-semibold text-teal-900 hover:bg-teal-100"
            >
              Classic Trait Showdown
            </button>
            <button
              type="button"
              onClick={handleOneClickDemo}
              className="rounded-xl border border-stone-300 bg-white px-4 py-3 text-sm font-semibold text-stone-900 shadow-xs transition hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
            >
              One-click demo
            </button>
            {setup?.openLab && <button type="button" className="rounded-xl border border-teal-700 px-4 py-3 text-sm font-semibold text-teal-900 hover:bg-teal-50" onClick={() => handleQuickStart(true)}>
              Test in lab
            </button>}
            <button
              type="button"
              onClick={() => handleQuickStart()}
              className="rounded-xl border border-teal-800 bg-teal-800 px-6 py-3 text-sm font-semibold text-white shadow-xs transition hover:bg-teal-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
            >
              Quick Start
            </button>
          </div>
        </div>

        <dl className="mt-4 flex flex-wrap gap-x-6 gap-y-2 text-xs text-stone-600">
          <div>
            <dt className="inline font-medium text-stone-500">Bounds: </dt>
            <dd className="inline font-mono font-semibold text-stone-800">
              {curated.map.width}×{curated.map.height}
            </dd>
          </div>
          <div>
            <dt className="inline font-medium text-stone-500">Routes: </dt>
            <dd className="inline font-semibold text-stone-800">
              {curated.map.routes.length} defined
            </dd>
          </div>
          <div>
            <dt className="inline font-medium text-stone-500">Tick limit: </dt>
            <dd className="inline font-mono font-semibold text-stone-800 tabular-nums">
              {limit !== null
                ? `${limit} (${formatSimTime(limit)})`
                : 'Unlimited'}
            </dd>
          </div>
          <div>
            <dt className="inline font-medium text-stone-500">Participants: </dt>
            <dd className="inline font-semibold text-stone-800">
              {characters.length} templates
            </dd>
          </div>
        </dl>
      </div>

      <div className="space-y-4 px-4 py-5 sm:px-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <fieldset>
            <legend className="text-xs font-semibold uppercase tracking-wide text-stone-500">
              Template preset rosters
            </legend>
            <div className="mt-2 flex flex-wrap gap-2">
              {COURSE_TEMPLATE_SETS.map((set) => {
                const active = set.id === templateSetId
                return (
                  <button
                    key={set.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => handleTemplateSet(set.id)}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700 ${
                      active
                        ? 'border-teal-800 bg-teal-800 text-white'
                        : 'border-stone-300 bg-white text-stone-800 hover:bg-stone-50'
                    }`}
                  >
                    {set.label}
                  </button>
                )
              })}
            </div>
            <p className="mt-1.5 text-xs text-stone-500">{selectedSet.description}</p>
          </fieldset>

          <div className="flex flex-wrap items-end gap-4">
            <label className="flex flex-col gap-1 text-xs font-medium text-stone-600">
              Seed
              <input
                type="text"
                inputMode="numeric"
                value={seedText}
                onChange={(event) => {
                  setSeedText(event.target.value)
                  clearFeedback()
                }}
                className="w-36 rounded-lg border border-stone-300 bg-white px-3 py-1.5 font-mono text-xs text-stone-900 tabular-nums focus-visible:outline-2 focus-visible:outline-teal-700"
              />
            </label>

            <label className="flex flex-col gap-1 text-xs font-medium text-stone-600">
              Starting speed
              <select value={initialSpeed} className="rounded-lg border border-stone-300 bg-white px-3 py-1.5"
                onChange={event => {
                  const speed = Number(event.target.value)
                  if (isSpeedMultiplier(speed)) setInitialSpeed(speed)
                }}>
                {SPEED_MULTIPLIERS.map(speed => <option key={speed} value={speed}>{speed}×</option>)}
              </select>
            </label>
            <label className="flex items-center gap-2 pb-1.5 text-xs font-medium text-stone-700">
              <input
                type="checkbox"
                checked={autoResume}
                onChange={(event) => setAutoResume(event.target.checked)}
                className="size-4 accent-teal-800"
              />
              Start playing immediately
            </label>
          </div>
        </div>

        <ul
          aria-label="Templates launching in Quick Start"
          className="flex flex-wrap gap-2"
        >
          {characters.map((character, idx) => (
            <li
              key={character.id}
              className="inline-flex max-w-full items-center gap-2 rounded-full border border-stone-200 bg-stone-50 px-3 py-1 text-xs font-medium text-stone-800"
            >
              <span
                aria-hidden="true"
                className="size-3 rounded-full border border-stone-900/50"
                style={{ backgroundColor: character.color }}
              />
              <span className="min-w-0 break-all">{character.name}</span>
              <span className="font-mono text-[10px] text-stone-500">L{idx + 1}</span>
            </li>
          ))}
        </ul>

        <div className="grid min-w-0 grid-cols-1 gap-3">
          <RosterEditor
            characters={characters}
            pool={rosterPool}
            capabilities={previewCapabilities}
            catalog={catalog}
            selectedCharacterId={activeCharacterId}
            rosterCustomized={rosterCustomized}
            onCountChange={handleCountChange}
            onToggleCharacter={handleToggleCharacter}
            onSelectCharacter={(id) => {
              setSelectedCharacterId(id)
              clearFeedback()
            }}
            onCreateCharacter={handleCreateCharacter}
            onCreateCharacterFull={handleCreateCharacterFull}
            budgetMode={budgetMode}
            onUpdateCharacter={handleUpdateCharacter}
            onResetDefaults={handleResetDefaults}
          />
          <BuildLibrary current={createBuild(active, activeValues, customTraits, budgetMode.mode)}
            onCopy={handleCopy} onReset={resetCharacter} atMax={characters.length >= MAX_ROSTER} />
          {teamMode && <fieldset className="rounded-xl border border-teal-200 bg-teal-50 p-4">
            <legend className="px-1 text-sm font-bold">Squads</legend>
            <div className="flex flex-wrap gap-3">
              {characters.map(character => <label key={character.id} className="flex min-w-0 flex-col gap-1 text-xs">
                Team for {character.name}
                <select className="rounded-lg border border-teal-300 bg-white p-2"
                  value={teams.find(t => t.memberTemplateIds.includes(character.id))?.id}
                  onChange={event => {
                    setTeamAssignments({ ...teamAssignments, [character.id]: event.target.value })
                    setRosterCustomized(true)
                    clearFeedback()
                  }}>
                  {teams.map(team => <option key={team.id} value={team.id}>{team.name}</option>)}
                </select>
              </label>)}
            </div>
          </fieldset>}
          <CharacterPreview character={active} catalog={catalog} values={activeValues} />
          <TraitEditor
            characters={characters}
            catalog={catalog}
            selectedCharacterId={activeCharacterId}
            budgetMode={budgetMode}
            customTraitIds={customTraitIds}
            onSelectCharacter={(id) => {
              setSelectedCharacterId(id)
              clearFeedback()
            }}
            onChangeCharacter={handleChangeCharacter}
            onChangeBudgetMode={handleBudgetModeChange}
            onApplySeededMix={handleApplySeededMix}
          />
          <div className="flex flex-col gap-3">
            <label className="flex items-center gap-2 rounded-xl border border-stone-200 bg-stone-50 px-3 py-2.5 text-xs font-medium text-stone-700">
              <input
                type="checkbox"
                checked={randomizeOrder}
                onChange={(event) => {
                  setRandomizeOrder(event.target.checked)
                  clearFeedback()
                }}
                className="size-4 accent-teal-800"
              />
              Randomize starting order from seed
            </label>
            <SettingsPanel compact />
            <CapabilitySettingsPanel
              characters={characters}
              state={capabilityState}
              balanced={budgetMode.mode === 'equal'}
              onChange={(next) => {
                setRosterCustomized(true)
                setCapabilityState(next)
                clearFeedback()
              }}
              selectedCharacterId={activeCharacterId}
              onSelectCharacter={(id) => setSelectedCharacterId(id)}
            />
          </div>
        </div>

        <CapabilitySpreadSummary
          rows={capabilitySpreads.rows}
          equal={capabilitySpreads.equal}
          percent={capabilityPercent}
        />

        {budgetMode.mode === 'unrestricted' && <CustomTraitBuilder
          catalog={catalog}
          customTraits={customTraits}
          onAddTrait={handleAddTrait}
          onRemoveTrait={handleRemoveCustomTrait}
        />}

        <FairnessIndicators indicators={fairness} />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm font-medium">{scenario.name} · {characters.length} characters · {initialSpeed}×</p>
          <button type="button" onClick={() => handleQuickStart()} className="rounded-xl bg-teal-800 px-5 py-3 text-sm font-bold text-white">
            Start simulation
          </button>
        </div>

        {errorMessage && (
          <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-800">
            {errorMessage}
          </p>
        )}
        {launchMessage && (
          <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-900">
            {launchMessage}
          </p>
        )}
      </div>

      <ScenarioBrowser selectedId={scenarioId} onSelect={handleScenarioSelect}
        rulesOverrides={{
          recoveryEnabled: curated.ruleset.recoveryPolicy.enabled,
          recoveryWindowTicks: curated.ruleset.recoveryPolicy.windowTicks,
          tiePolicy: curated.ruleset.endConditions.tiePolicy,
          longDurationEnabled: defaults.longDuration.enabled,
          checkpointIntervalTicks: defaults.longDuration.checkpointIntervalTicks,
          maxRecordedEvents: defaults.longDuration.maxRecordedEvents,
          teamStrategyId: defaults.teamStrategies[0]?.strategyId,
          ...rules,
        }}
        onRulesOverridesChange={next => { setRules(next); clearFeedback() }}
      />
    </section>
  )
}

function OBSTACLE_COURSE_CONFIGURATION_ROSTER(): readonly CharacterTemplate[] {
  return getTemplateSet('course').characters
}

interface CapabilitySpreadSummaryProps {
  readonly rows: readonly {
    readonly key: string
    readonly label: string
    readonly min: number
    readonly max: number
    readonly spread: number
  }[]
  readonly equal: boolean
  readonly percent: (value: number) => string
}

function CapabilitySpreadSummary({ rows, equal, percent }: CapabilitySpreadSummaryProps) {
  return (
    <section aria-labelledby="capability-spread-heading" className="rounded-xl border border-stone-200 bg-stone-50 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 id="capability-spread-heading" className="text-sm font-semibold text-stone-900">
          Capability spread
        </h4>
        <span
          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
            equal
              ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
              : 'border-sky-300 bg-sky-50 text-sky-900'
          }`}
        >
          {equal ? 'Tight parity' : 'Varied by design'}
        </span>
      </div>
      <ul aria-label="Capability spread by capability" className="mt-2 grid gap-1 sm:grid-cols-2 lg:grid-cols-4">
        {rows.map((row) => (
          <li key={row.key} className="flex items-center justify-between gap-2 rounded-lg border border-stone-200 bg-white px-2 py-1.5 text-[11px]">
            <span className="truncate text-stone-700">{row.label}</span>
            <span className="shrink-0 font-mono text-[10px] text-stone-600 tabular-nums">
              Δ {percent(row.spread)} <span className="text-stone-400">({percent(row.min)}–{percent(row.max)})</span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}
