/**
 * Memory-aware bridge for user questions.
 *
 * Two jobs, both observation-only:
 *
 * 1. Enrich a question whose wording matches one the user already answered, so
 *    the previous decision is visible as context instead of being asked again
 *    from scratch. The hint is display text; option labels stay untouched so
 *    model-facing answers keep their meaning.
 * 2. Capture the question/answer pair once it settles so the memory grows from
 *    real decisions rather than from the model's summary of them.
 */

import { clip, similarity } from './text.js'

/** Locale-specific hint copy. */
const HINT_TEXT = {
  en: 'Last time you resolved a similar decision you chose:',
  zh: '上次遇到相似决策时你选择了：',
}

/** Forget an unpaired question after this long. */
const PENDING_TTL_MS = 15 * 60 * 1000

/** Bound the pending table so a lost result cannot grow it without limit. */
const MAX_PENDING = 64

/** Maximum similarity-search results considered for one request. */
const MAX_RECORDS_PER_REQUEST = 6

/** Resolve the hint intro for one locale, falling back to English. */
function hintIntro(locale) {
  return HINT_TEXT[locale] ?? HINT_TEXT.en
}

/**
 * Append a short precedent note to a question's `detail` without changing its
 * wording or options.
 *
 * @param {object} question - one `AskUserQuestionItem`.
 * @param {object} record - memory question record.
 * @param {string} [locale] - copy locale (`en` or `zh`).
 * @returns {object} a new item, or the original when there is nothing to add.
 */
export function enrichQuestion(question, record, locale = 'en') {
  const decided = [record.selected[0], record.custom].filter((value) => typeof value === 'string' && value.length > 0).join(' / ')
  if (decided.length === 0) return question
  const intro = hintIntro(locale)
  return {
    ...question,
    detail: question.detail === undefined || question.detail.trim().length === 0
      ? `${intro} ${clip(decided, 160)}`
      : `${question.detail}\n\n${intro} ${clip(decided, 160)}`,
  }
}

/** Remove an injected hint from stored question text. */
export function stripHint(text) {
  for (const intro of Object.values(HINT_TEXT)) {
    const appended = text.indexOf(`\n\n${intro}`)
    if (appended >= 0) return text.slice(0, appended).trimEnd()
    if (text.startsWith(intro)) return ''
  }
  return text
}

/**
 * Apply memory hints to one `user-questions/request` batch.
 *
 * @param {Array<object>} questions - request questions.
 * @param {import('./memory.js').MemoryStore | undefined} store - memory store.
 * @param {string} [locale] - copy locale (`en` or `zh`).
 * @returns {{ questions: Array<object>, enriched: Array<object> } | undefined} replacement batch, or undefined when unchanged.
 */
export function enrichQuestions(questions, store, locale = 'en') {
  if (store === undefined || !store.enabled || questions.length === 0) return undefined
  const enriched = []
  let changed = false
  for (const question of questions) {
    const records = store.similar(question.question, 'question', { minimum: 0.55, limit: MAX_RECORDS_PER_REQUEST })
    let next = question
    for (const record of records) {
      const candidate = enrichQuestion(next, record, locale)
      if (candidate !== next) {
        next = candidate
        break
      }
    }
    if (next !== question) changed = true
    enriched.push(next)
  }
  return changed ? { questions: enriched, enriched } : undefined
}

/**
 * Read the answer batch out of a recorded `ask_user_question` tool value.
 *
 * @param {unknown} value - tool output value.
 * @returns {Array<{ id: string, selected: string[], custom?: string }> | undefined} answer batch.
 */
export function answerBatchOf(value) {
  if (typeof value !== 'object' || value === null || !Array.isArray(value.answers)) return undefined
  const answers = []
  for (const item of value.answers) {
    if (typeof item !== 'object' || item === null || typeof item.id !== 'string') continue
    answers.push({
      id: item.id,
      selected: Array.isArray(item.selected) ? item.selected.filter((entry) => typeof entry === 'string') : [],
      ...typeof item.custom === 'string' ? { custom: item.custom } : {},
    })
  }
  return answers.length > 0 ? answers : undefined
}

/** Tracks question text by id until the answer settles, so memory stores original wording. */
export class QuestionBridge {
  /**
   * @param {{ store: () => (import('./memory.js').MemoryStore | undefined) }} options - memory accessor.
   */
  constructor(options) {
    this.store = options.store
    /** @type {Map<string, Map<string, { question: string, options: Array<object>, at: number }>>} */
    this.pending = new Map()
  }

  /**
   * Remember the questions of one request, keyed by question id.
   *
   * @param {string} agentId - asking agent's session id.
   * @param {Array<object>} questions - the batch as the answerer sees it.
   */
  track(agentId, questions) {
    const table = this.pending.get(agentId) ?? new Map()
    const now = Date.now()
    for (const [id, entry] of table) {
      if (now - entry.at > PENDING_TTL_MS) table.delete(id)
    }
    while (table.size >= MAX_PENDING) {
      const oldest = [...table.entries()].sort((left, right) => left[1].at - right[1].at)[0]
      if (oldest === undefined) break
      table.delete(oldest[0])
    }
    for (const question of questions) {
      if (typeof question?.id !== 'string') continue
      table.set(question.id, {
        question: stripHint(question.question),
        options: Array.isArray(question.options) ? question.options.map((option) => ({ ...option })) : [],
        at: now,
      })
    }
    this.pending.set(agentId, table)
  }

  /**
   * Pair a settled tool result with its tracked questions and remember it.
   *
   * @param {string} agentId - asking agent's session id.
   * @param {unknown} value - `ask_user_question` tool output value.
   * @returns {boolean} whether a record was captured.
   */
  settle(agentId, value) {
    const answers = answerBatchOf(value)
    if (answers === undefined) return false
    const store = this.store()
    if (store === undefined || !store.enabled) return false
    const table = this.pending.get(agentId)
    let captured = false
    for (const answer of answers) {
      const entry = table?.get(answer.id)
      if (entry === undefined) continue
      const skipped = answer.selected.length === 0 && (answer.custom === undefined || answer.custom.trim().length === 0)
      if (skipped) continue
      store.addQuestion({
        id: `${agentId}:${answer.id}:${Date.now()}`,
        question: entry.question,
        options: entry.options,
        selected: answer.selected.slice(0, 8).map((label) => label.slice(0, 300)),
        ...answer.custom === undefined ? {} : { custom: answer.custom.slice(0, 500) },
        sessionId: agentId,
        at: Date.now(),
      })
      table.delete(answer.id)
      captured = true
    }
    if (table !== undefined && table.size === 0) this.pending.delete(agentId)
    if (captured) store.save()
    return captured
  }

  /** Drop everything tracked for one disposed agent. */
  dispose(agentId) {
    this.pending.delete(agentId)
  }
}
