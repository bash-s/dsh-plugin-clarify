/**
 * Hand-written config schema and normalizer.
 *
 * The plugin carries no runtime dependencies, so instead of a schema builder it
 * exports a [Standard Schema](https://github.com/standard-schema/standard-schema)
 * object, which is exactly what Cordis resolves and validates a plugin's Config
 * with. Every field is optional and has a default, so a bare `- id: clarify`
 * row works without a config block.
 *
 * Unknown keys are rejected on purpose: a typo in `cordis.patch.yml` should
 * fail at load, not silently keep a default. Because the schema is not a native
 * Schemastery graph, DSH's Plugin Manager shows this row's config as
 * `unsupported` and offers no form; configuration is edited in the profile's
 * `cordis.patch.yml`, which is documented in the README.
 */

/** Built-in irreversible-operation categories selectable through `gate.defaults`. */
export const GATE_CATEGORIES = ['delete', 'publish', 'destructive', 'privilege', 'all']

/** Gate modes. */
export const GATE_MODES = ['deny', 'ask', 'off']

/** Intent modes accepted by the `record_task_intent` tool. */
export const INTENT_MODES = ['execute', 'ask', 'object']

const DEFAULTS = {
  enabled: true,
  prompt: { enabled: true, prefix: '' },
  gate: {
    mode: 'deny',
    defaults: ['delete', 'publish', 'destructive'],
    rules: [],
    exemptTools: ['record_task_intent', 'ask_user_question'],
  },
  memory: { enabled: true, path: '', maxRecords: 200 },
  questions: { memoryHints: true, approvalContext: true, locale: 'en' },
}

const TOP_LEVEL_KEYS = ['enabled', 'prompt', 'gate', 'memory', 'questions']
const PROMPT_KEYS = ['enabled', 'prefix']
const GATE_KEYS = ['mode', 'defaults', 'rules', 'exemptTools']
const RULE_KEYS = ['tool', 'pattern', 'reason', 'id']
const MEMORY_KEYS = ['enabled', 'path', 'maxRecords']
const QUESTION_KEYS = ['memoryHints', 'approvalContext', 'locale']

/**
 * Validate and normalize one raw config object.
 *
 * @param {unknown} raw - the row's `config` from `cordis.patch.yml`.
 * @returns {{ value: object } | { issues: Array<{ message: string, path?: Array<string | number> }> }}
 */
export function validateConfig(raw) {
  const issues = []
  const config = raw === undefined || raw === null ? {} : raw
  if (typeof config !== 'object' || Array.isArray(config)) {
    return { issues: [{ message: 'config must be an object' }] }
  }

  const checkKeys = (object, allowed, path) => {
    for (const key of Object.keys(object)) {
      if (!allowed.includes(key)) issues.push({ message: `unknown config field "${key}"`, path: [...path, key] })
    }
  }
  const expectBoolean = (value, path, fallback) => {
    if (value === undefined) return fallback
    if (typeof value !== 'boolean') {
      issues.push({ message: 'expected a boolean', path })
      return fallback
    }
    return value
  }
  const expectString = (value, path, fallback) => {
    if (value === undefined) return fallback
    if (typeof value !== 'string') {
      issues.push({ message: 'expected a string', path })
      return fallback
    }
    return value
  }
  const expectStringArray = (value, path, fallback) => {
    if (value === undefined) return fallback
    if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
      issues.push({ message: 'expected an array of strings', path })
      return fallback
    }
    return [...value]
  }
  const expectEnum = (value, allowed, path, fallback) => {
    if (value === undefined) return fallback
    if (!allowed.includes(value)) {
      issues.push({ message: `expected one of ${allowed.join(', ')}`, path })
      return fallback
    }
    return value
  }
  const expectObject = (value, path) => {
    if (value === undefined) return undefined
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      issues.push({ message: 'expected an object', path })
      return undefined
    }
    return value
  }

  checkKeys(config, TOP_LEVEL_KEYS, [])

  const resolved = {
    enabled: expectBoolean(config.enabled, ['enabled'], DEFAULTS.enabled),
    prompt: { ...DEFAULTS.prompt },
    gate: { ...DEFAULTS.gate },
    memory: { ...DEFAULTS.memory },
    questions: { ...DEFAULTS.questions },
  }

  const prompt = expectObject(config.prompt, ['prompt'])
  if (prompt !== undefined) {
    checkKeys(prompt, PROMPT_KEYS, ['prompt'])
    resolved.prompt.enabled = expectBoolean(prompt.enabled, ['prompt', 'enabled'], DEFAULTS.prompt.enabled)
    resolved.prompt.prefix = expectString(prompt.prefix, ['prompt', 'prefix'], DEFAULTS.prompt.prefix)
  }

  const gate = expectObject(config.gate, ['gate'])
  if (gate !== undefined) {
    checkKeys(gate, GATE_KEYS, ['gate'])
    resolved.gate.mode = expectEnum(gate.mode, GATE_MODES, ['gate', 'mode'], DEFAULTS.gate.mode)
    const selected = expectStringArray(gate.defaults, ['gate', 'defaults'], DEFAULTS.gate.defaults)
    for (const category of selected) {
      if (!GATE_CATEGORIES.includes(category)) {
        issues.push({ message: `unknown category "${category}"; expected one of ${GATE_CATEGORIES.join(', ')}`, path: ['gate', 'defaults'] })
      }
    }
    resolved.gate.defaults = selected
    resolved.gate.exemptTools = expectStringArray(gate.exemptTools, ['gate', 'exemptTools'], DEFAULTS.gate.exemptTools)
    const rules = []
    if (gate.rules !== undefined) {
      if (!Array.isArray(gate.rules)) {
        issues.push({ message: 'expected an array of rules', path: ['gate', 'rules'] })
      } else {
        gate.rules.forEach((rule, index) => {
          const path = ['gate', 'rules', index]
          if (typeof rule !== 'object' || rule === null || Array.isArray(rule)) {
            issues.push({ message: 'expected an object', path })
            return
          }
          checkKeys(rule, RULE_KEYS, path)
          const tool = expectString(rule.tool, [...path, 'tool'], undefined)
          if (tool === undefined || tool.trim().length === 0) {
            issues.push({ message: 'a rule needs a non-empty "tool"', path })
            return
          }
          const pattern = expectString(rule.pattern, [...path, 'pattern'], undefined)
          if (pattern !== undefined) {
            try {
              new RegExp(pattern)
            } catch (error) {
              issues.push({ message: `invalid regular expression: ${String(error?.message ?? error)}`, path: [...path, 'pattern'] })
              return
            }
          }
          const reason = expectString(rule.reason, [...path, 'reason'], undefined)
          const id = expectString(rule.id, [...path, 'id'], undefined)
          rules.push({
            tool: tool.trim(),
            ...pattern === undefined ? {} : { pattern },
            ...reason === undefined ? {} : { reason },
            ...id === undefined ? {} : { id },
          })
        })
      }
    }
    resolved.gate.rules = rules
  }

  const memory = expectObject(config.memory, ['memory'])
  if (memory !== undefined) {
    checkKeys(memory, MEMORY_KEYS, ['memory'])
    resolved.memory.enabled = expectBoolean(memory.enabled, ['memory', 'enabled'], DEFAULTS.memory.enabled)
    resolved.memory.path = expectString(memory.path, ['memory', 'path'], DEFAULTS.memory.path)
    const max = memory.maxRecords === undefined ? DEFAULTS.memory.maxRecords : memory.maxRecords
    if (typeof max !== 'number' || !Number.isInteger(max) || max < 1 || max > 10_000) {
      issues.push({ message: 'expected an integer between 1 and 10000', path: ['memory', 'maxRecords'] })
    } else {
      resolved.memory.maxRecords = max
    }
  }

  const questions = expectObject(config.questions, ['questions'])
  if (questions !== undefined) {
    checkKeys(questions, QUESTION_KEYS, ['questions'])
    resolved.questions.memoryHints = expectBoolean(questions.memoryHints, ['questions', 'memoryHints'], DEFAULTS.questions.memoryHints)
    resolved.questions.approvalContext = expectBoolean(questions.approvalContext, ['questions', 'approvalContext'], DEFAULTS.questions.approvalContext)
    resolved.questions.locale = expectEnum(questions.locale, ['en', 'zh'], ['questions', 'locale'], DEFAULTS.questions.locale)
  }

  return issues.length > 0 ? { issues } : { value: resolved }
}

/** Standard Schema v1 entry point consumed by the Cordis plugin loader. */
export const Config = {
  '~standard': {
    version: 1,
    vendor: 'dsh-plugin-clarify',
    validate: validateConfig,
  },
}

export default Config
