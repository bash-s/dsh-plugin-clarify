/**
 * The `record_task_intent` tool: the declaration step of the gate.
 *
 * The model supplies a structured reading of the instruction. When the reading
 * is ambiguous (`ask`) or conflicts with an observation (`object`), the same
 * call turns that reading into labeled options for the user and waits for a
 * decision, so the declaration and the question are one operation instead of
 * two prompts that can drift apart.
 */

import { INTENT_MODES } from '../lib/config.js'
import { clip } from '../lib/text.js'

/** Tool name shared by the gate denial text and the protocol section. */
export const TOOL_NAME = 'record_task_intent'

/** Maximum entries accepted per list field. */
const LIST_LIMIT = 20
/** Maximum characters accepted per list entry. */
const ITEM_LIMIT = 400
/** Maximum characters accepted for the goal. */
const GOAL_LIMIT = 2000
/** Maximum characters accepted for the conflict statement. */
const CONFLICT_LIMIT = 2000

const PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    goal: {
      type: 'string',
      description: 'One sentence restating the objective in your own words, specific enough that a different reading would be visibly different.',
    },
    out_of_scope: {
      type: 'array',
      description: 'What you deliberately exclude because the user did not ask for it. State the boundary explicitly; disagreements hide here.',
      items: { type: 'string' },
    },
    assumptions: {
      type: 'array',
      description: 'Defaults you adopt where the instruction is silent. A stated assumption is cheaper for the user than a question.',
      items: { type: 'string' },
    },
    mode: {
      type: 'string',
      enum: INTENT_MODES,
      description: '`execute` when the reading is clear; `ask` when two or more readings produce materially different results; `object` when the instruction contradicts an observed fact.',
    },
    options: {
      type: 'array',
      description: 'Only for `ask`: 2-4 labeled readings. Each option label states what you would do; its description states the consequence. Put the recommended one first and append "(Recommended)" to its label.',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          label: { type: 'string' },
          description: { type: 'string' },
        },
        required: ['label'],
      },
    },
    conflict: {
      type: 'string',
      description: 'Only for `object`: the instruction or fact that conflicts, the evidence you observed, the consequence, and your alternative.',
    },
  },
  required: ['goal', 'mode'],
}

const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    status: {
      type: 'string',
      enum: ['active', 'stale', 'needs_decision', 'ask_unavailable'],
      description: '`active` opens the gate for this instruction; `stale` means a newer instruction arrived; `needs_decision` means the question is open; `ask_unavailable` means the user question could not be asked and the declaration alone was stored.',
    },
    goal: { type: 'string' },
    mode: { type: 'string' },
    summary: { type: 'string' },
    decision: { type: 'string' },
    precedents: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          goal: { type: 'string' },
          out_of_scope: { type: 'array', items: { type: 'string' } },
          assumptions: { type: 'array', items: { type: 'string' } },
          mode: { type: 'string' },
          decision: { type: 'string' },
          at: { type: 'string' },
        },
      },
    },
  },
  required: ['status', 'goal', 'summary'],
}

/** Read one optional string list, validating length and types. */
function readList(value, field, issues) {
  if (value === undefined) return []
  if (!Array.isArray(value)) {
    issues.push(`${field} must be an array of strings`)
    return []
  }
  const result = []
  for (const item of value) {
    if (typeof item !== 'string') {
      issues.push(`${field} must contain only strings`)
      continue
    }
    const text = item.trim()
    if (text.length === 0) continue
    result.push(text.slice(0, ITEM_LIMIT))
    if (result.length >= LIST_LIMIT) break
  }
  return result
}

/**
 * Validate tool arguments without a schema library.
 *
 * @param {unknown} raw - parsed arguments.
 * @returns {{ value: object } | { issues: string[] }} normalized arguments or issues.
 */
export function readIntentArguments(raw) {
  const issues = []
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { issues: ['arguments must be an object'] }
  }
  const goal = typeof raw.goal === 'string' ? raw.goal.trim() : ''
  if (goal.length === 0) issues.push('goal must be a non-empty string')
  const mode = raw.mode
  if (!INTENT_MODES.includes(mode)) issues.push(`mode must be one of ${INTENT_MODES.join(', ')}`)
  const options = []
  if (raw.options !== undefined) {
    if (!Array.isArray(raw.options)) {
      issues.push('options must be an array')
    } else {
      for (const option of raw.options) {
        if (typeof option !== 'object' || option === null) {
          issues.push('each option must be an object')
          continue
        }
        const label = typeof option.label === 'string' ? option.label.trim() : ''
        if (label.length === 0) {
          issues.push('each option needs a non-empty label')
          continue
        }
        options.push({
          label: label.slice(0, 200),
          ...typeof option.description === 'string' && option.description.trim().length > 0
            ? { description: option.description.trim().slice(0, 400) }
            : {},
        })
        if (options.length >= 4) break
      }
    }
  }
  if (mode === 'ask' && options.length < 2) issues.push('mode "ask" needs 2-4 options so the user can choose instead of describing')
  const conflict = typeof raw.conflict === 'string' ? raw.conflict.trim() : ''
  if (mode === 'object' && conflict.length === 0) issues.push('mode "object" needs a conflict statement with the evidence')
  if (issues.length > 0) return { issues }
  return {
    value: {
      goal: goal.slice(0, GOAL_LIMIT),
      outOfScope: readList(raw.out_of_scope, 'out_of_scope', issues),
      assumptions: readList(raw.assumptions, 'assumptions', issues),
      mode,
      options,
      conflict: conflict.slice(0, CONFLICT_LIMIT),
    },
  }
}

/**
 * Format stored records as bounded precedent entries for the tool result.
 *
 * @param {Array<object>} records - memory intent records.
 * @returns {Array<object>} model-facing precedents.
 */
export function formatPrecedents(records) {
  return records.slice(0, 3).map((record) => ({
    goal: clip(record.goal, 240),
    ...record.outOfScope.length > 0 ? { out_of_scope: record.outOfScope.map((item) => clip(item, 160)) } : {},
    ...record.assumptions.length > 0 ? { assumptions: record.assumptions.map((item) => clip(item, 160)) } : {},
    mode: record.mode,
    ...record.decision === undefined ? {} : { decision: clip(record.decision, 240) },
    at: new Date(record.at).toISOString(),
  }))
}

/** Locale-specific question copy for the two decision modes. */
const QUESTION_TEXT = {
  en: {
    reading: 'My current reading:',
    excluded: 'Excluded:',
    assumed: 'Assumed:',
    conflict: 'Conflict:',
    askHeader: 'Clarify task',
    askQuestion: 'Which reading matches what you want?',
    askEscape: { label: 'None of these — I will describe it', description: 'Reply with the correct reading in your own words.' },
    objectHeader: 'Check before I proceed',
    objectQuestion: 'Your instruction conflicts with what I observed. How should I proceed?',
    objectOptions: [
      { label: 'Use my alternative (Recommended)', description: 'I follow the alternative in the conflict note instead of the original instruction.' },
      { label: 'Continue as instructed anyway', description: 'I ignore the conflict and carry out the original instruction, accepting the stated consequence.' },
      { label: 'Stop — I will revise the instruction', description: 'I make no changes and wait for your updated instruction.' },
    ],
  },
  zh: {
    reading: '我当前的理解：',
    excluded: '不包含：',
    assumed: '假设：',
    conflict: '冲突：',
    askHeader: '澄清任务',
    askQuestion: '下面哪个理解符合你的意图？',
    askEscape: { label: '都不是 —— 我来描述', description: '请用自己的话说明正确的理解。' },
    objectHeader: '执行前确认',
    objectQuestion: '你的指令与我观察到的事实冲突，要如何继续？',
    objectOptions: [
      { label: '采用替代方案（Recommended）', description: '我按冲突说明里的替代方案执行，不照原指令做。' },
      { label: '仍按原指令继续', description: '我忽略该冲突照原指令执行，并接受上面列出的后果。' },
      { label: '停止 —— 我来修改指令', description: '我不做任何改动，等你更新指令。' },
    ],
  },
}

/** Resolve one locale's question copy, falling back to English. */
function questionText(locale) {
  return QUESTION_TEXT[locale] ?? QUESTION_TEXT.en
}

/**
 * Build the user question for an ambiguous or conflicting declaration.
 *
 * @param {object} input - validated arguments.
 * @param {string} [locale] - copy locale (`en` or `zh`).
 * @returns {{ id: string, question: string, header: string, detail: string, options: Array<{ label: string, description?: string }> }}
 */
export function intentQuestion(input, locale = 'en') {
  const t = questionText(locale)
  const detail = [
    `${t.reading} ${input.goal}`,
    input.outOfScope.length > 0 ? `${t.excluded} ${input.outOfScope.join('; ')}` : undefined,
    input.assumptions.length > 0 ? `${t.assumed} ${input.assumptions.join('; ')}` : undefined,
    input.mode === 'object' && input.conflict.length > 0 ? `${t.conflict} ${input.conflict}` : undefined,
  ].filter((line) => line !== undefined).join('\n')
  if (input.mode === 'ask') {
    return {
      id: 'clarify-intent',
      header: t.askHeader,
      question: t.askQuestion,
      detail,
      options: [...input.options, t.askEscape],
    }
  }
  return {
    id: 'clarify-conflict',
    header: t.objectHeader,
    question: t.objectQuestion,
    detail,
    options: t.objectOptions.map((option) => ({ ...option })),
  }
}

/**
 * Human-readable rendering of one recorded intent.
 *
 * @param {{ goal: string, outOfScope: string[], assumptions: string[], mode: string }} intent - stored declaration.
 * @returns {string} model-facing summary.
 */
export function renderDeclaration(intent) {
  const lines = [`Task intent: ${intent.goal}`]
  lines.push(`Excluded: ${intent.outOfScope.length > 0 ? intent.outOfScope.join('; ') : '(none stated)'}`)
  lines.push(`Assumed: ${intent.assumptions.length > 0 ? intent.assumptions.join('; ') : '(none stated)'}`)
  return lines.join('\n')
}

/**
 * Execute the declaration: validate, optionally ask, then record.
 *
 * @param {object} input - validated arguments.
 * @param {{ agentId: string, ask: ((request: object) => Promise<object>) | undefined, state: import('./state.js').IntentBook, store: import('./memory.js').MemoryStore | undefined, locale?: string }} deps - execution services.
 * @returns {Promise<object>} tool output value.
 */
export async function executeRecordIntent(input, deps) {
  const precedents = deps.store === undefined ? [] : formatPrecedents(deps.store.similar(input.goal, 'intent'))
  const base = {
    goal: input.goal,
    mode: input.mode,
    ...precedents.length > 0 ? { precedents } : {},
  }

  if (input.mode === 'execute') {
    const state = deps.state.declare(deps.agentId, input)
    if (deps.store !== undefined) {
      deps.store.addIntent({ ...state, sessionId: deps.agentId })
      deps.store.save()
    }
    return {
      status: 'active',
      ...base,
      summary: renderDeclaration(state),
    }
  }

  // `ask` and `object` present a decision. A declaration is stored first so a
  // failed question still leaves the reading on record and does not trap the
  // model in a retry loop.
  const state = deps.state.declare(deps.agentId, input)
  if (deps.ask === undefined) {
    return {
      status: 'ask_unavailable',
      ...base,
      summary: `${renderDeclaration(state)}\nThe user question could not be asked in this context (child agents cannot ask the user directly). Report the unresolved decision in your final answer instead.`,
    }
  }
  const question = intentQuestion(input, deps.locale)
  let answer
  try {
    answer = await deps.ask({ questions: [question] })
  } catch (error) {
    return {
      status: 'ask_unavailable',
      ...base,
      summary: `${renderDeclaration(state)}\nThe user question failed: ${clip(String(error?.message ?? error), 240)}. Continue only if the assumption is safe; otherwise report the open decision.`,
    }
  }
  const item = answer.answers.find((entry) => entry.id === question.id) ?? answer.answers[0]
  const decision = item === undefined
    ? undefined
    : [item.custom?.trim(), ...item.selected].filter((part) => typeof part === 'string' && part.length > 0).join(' / ')
  if (decision === undefined || decision.length === 0) {
    return {
      status: 'needs_decision',
      ...base,
      summary: `${renderDeclaration(state)}\nThe user skipped the question. Continue with the declared assumption only when it is safe; otherwise stop and report the open decision.`,
    }
  }
  const decided = deps.state.decide(deps.agentId, decision) ?? state
  if (deps.store !== undefined) {
    deps.store.addIntent({ ...decided, sessionId: deps.agentId })
    // The question was asked and answered inside this tool, so its own result
    // never reaches the generic `ask_user_question` settlement path. Record the
    // pair here so the same ambiguity is not asked twice.
    deps.store.addQuestion({
      id: `${deps.agentId}:${question.id}:${Date.now()}`,
      // Carry the goal so two different ambiguities never collapse into one
      // memory record just because they share the same card wording.
      question: `${question.question}${deps.locale === 'zh' ? `（${clip(input.goal, 120)}）` : ` (${clip(input.goal, 120)})`}`,
      options: question.options,
      selected: Array.isArray(item?.selected) ? item.selected.slice(0, 8) : [],
      ...typeof item?.custom === 'string' && item.custom.length > 0 ? { custom: item.custom.slice(0, 500) } : {},
      sessionId: deps.agentId,
      at: Date.now(),
    })
    deps.store.save()
  }
  return {
    status: 'active',
    ...base,
    decision,
    summary: `${renderDeclaration(decided)}\nUser decision: ${decision}`,
  }
}

/**
 * Render the tool output as content blocks.
 *
 * @param {object} value - tool output value.
 * @returns {Array<{ type: 'text', text: string }>} content blocks.
 */
export function renderRecordIntent(value) {
  const lines = [`[${value.status}] ${value.summary}`]
  if (value.precedents !== undefined) {
    lines.push('Precedents from earlier sessions (defaults, not locks):')
    for (const precedent of value.precedents) {
      const parts = [`- ${precedent.goal}`, `mode=${precedent.mode}`]
      if (precedent.decision !== undefined) parts.push(`decided: ${precedent.decision}`)
      if (precedent.out_of_scope !== undefined) parts.push(`excluded: ${precedent.out_of_scope.join('; ')}`)
      if (precedent.assumptions !== undefined) parts.push(`assumed: ${precedent.assumptions.join('; ')}`)
      lines.push(parts.join(' | '))
    }
  }
  return [{ type: 'text', text: lines.join('\n') }]
}

/**
 * Build the registry-ready tool definition.
 *
 * @param {{ agentId: () => string, state: import('./state.js').IntentBook, store: () => (import('./memory.js').MemoryStore | undefined), ask: ((request: object) => Promise<object>) | undefined, warn: (message: string) => void }} deps - plugin services.
 * @returns {object} tool definition for `ctx.tools.register()`.
 */
export function createRecordIntentTool(deps) {
  return {
    name: TOOL_NAME,
    description: 'Declare what you understood about the current instruction before acting: the goal, what is out of scope, and the assumptions you adopt. '
      + 'Call it once per instruction before the first tool call that changes something, runs a command, or is otherwise irreversible. '
      + `With mode "ask" it also asks the user to choose between labeled readings; with mode "object" it asks the user to decide when the instruction conflicts with what you observed. `
      + 'It returns precedents from earlier sessions so a previously resolved ambiguity becomes a stated assumption instead of a repeated question.',
    parameters: PARAMETERS,
    output: {
      schema: OUTPUT_SCHEMA,
      render: (_args, value) => renderRecordIntent(value),
    },
    async execute(args, exec) {
      const parsed = readIntentArguments(args)
      if (parsed.issues !== undefined) {
        throw new Error(`record_task_intent: ${parsed.issues.join('; ')}`)
      }
      const agentId = exec.agent?.id ?? deps.agentId()
      const store = deps.store()
      try {
        return await executeRecordIntent(parsed.value, {
          agentId,
          state: deps.state,
          store,
          locale: deps.locale,
          ask: deps.ask === undefined
            ? undefined
            : async (request) => deps.ask({
              ...request,
              ...exec.agent === undefined ? {} : { agent: exec.agent },
              signal: exec.signal,
            }),
        })
      } catch (error) {
        deps.warn(`record_task_intent failed: ${String(error?.message ?? error)}`)
        throw error
      }
    },
  }
}
