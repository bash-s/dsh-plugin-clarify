/**
 * Cross-session clarification memory.
 *
 * This is a derived cache, not a source of truth: everything the agent sees is
 * reconstructed from session events on every turn, and the store only carries
 * what one session cannot see — how a *different* session resolved the same
 * kind of ambiguity. A corrupt or missing file therefore degrades the plugin to
 * "ask again", never to a broken session.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { similarity } from './text.js'

const FORMAT_VERSION = 1

/** Window inside which the same session's same-goal declaration is a correction, not a new precedent. */
const REDECLARE_WINDOW_MS = 10 * 60 * 1000

/** Normalize one persisted record, dropping malformed entries. */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readStringArray(value, max, maxLength) {
  if (!Array.isArray(value)) return []
  return value
    .filter((item) => typeof item === 'string')
    .slice(0, max)
    .map((item) => item.slice(0, maxLength))
}

function normalizeIntent(record) {
  if (!isPlainObject(record) || typeof record.goal !== 'string' || record.goal.trim().length === 0) return undefined
  return {
    kind: 'intent',
    id: typeof record.id === 'string' ? record.id : '',
    goal: record.goal.slice(0, 2000),
    outOfScope: readStringArray(record.outOfScope, 12, 300),
    assumptions: readStringArray(record.assumptions, 12, 300),
    mode: ['execute', 'ask', 'object'].includes(record.mode) ? record.mode : 'execute',
    decision: typeof record.decision === 'string' ? record.decision.slice(0, 500) : undefined,
    sessionId: typeof record.sessionId === 'string' ? record.sessionId.slice(0, 200) : '',
    at: Number.isFinite(record.at) ? record.at : Date.now(),
  }
}

function normalizeQuestion(record) {
  if (!isPlainObject(record) || typeof record.question !== 'string' || record.question.trim().length === 0) return undefined
  const options = Array.isArray(record.options)
    ? record.options
      .filter((option) => isPlainObject(option) && typeof option.label === 'string')
      .slice(0, 8)
      .map((option) => ({
        label: option.label.slice(0, 300),
        ...typeof option.description === 'string' ? { description: option.description.slice(0, 500) } : {},
      }))
    : []
  return {
    kind: 'question',
    id: typeof record.id === 'string' ? record.id : '',
    question: record.question.slice(0, 2000),
    options,
    selected: readStringArray(record.selected, 8, 300),
    custom: typeof record.custom === 'string' ? record.custom.slice(0, 500) : undefined,
    sessionId: typeof record.sessionId === 'string' ? record.sessionId.slice(0, 200) : '',
    at: Number.isFinite(record.at) ? record.at : Date.now(),
  }
}

/** Serializable memory document. */
export function emptyMemory() {
  return { version: FORMAT_VERSION, intents: [], questions: [] }
}

/**
 * Load and validate a memory document from disk.
 *
 * @param {string} path - absolute memory file path.
 * @param {{ warn?: (message: string) => void }} [options] - diagnostic sink.
 * @returns {ReturnType<typeof emptyMemory>} validated document; empty when absent or unreadable.
 */
export function readMemory(path, options = {}) {
  if (!path || !existsSync(path)) return emptyMemory()
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'))
    if (!isPlainObject(parsed)) throw new Error('memory document is not an object')
    return {
      version: FORMAT_VERSION,
      intents: (Array.isArray(parsed.intents) ? parsed.intents : []).map(normalizeIntent).filter(Boolean),
      questions: (Array.isArray(parsed.questions) ? parsed.questions : []).map(normalizeQuestion).filter(Boolean),
    }
  } catch (error) {
    options.warn?.(`clarify memory at ${path} could not be read (${String(error?.message ?? error)}); continuing with an empty memory`)
    return emptyMemory()
  }
}

/**
 * Write a memory document atomically (temp file + rename).
 *
 * @param {string} path - absolute memory file path.
 * @param {ReturnType<typeof emptyMemory>} document - document to persist.
 */
export function writeMemory(path, document) {
  mkdirSync(dirname(path), { recursive: true })
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(temporary, `${JSON.stringify(document, null, 2)}\n`, 'utf8')
  renameSync(temporary, path)
}

/** Most similar records first, above `minimum` similarity. */
function rank(records, text, field, minimum, limit) {
  return records
    .map((record) => ({ record, score: similarity(text, record[field]) }))
    .filter((entry) => entry.score >= minimum)
    .sort((left, right) => right.score - left.score || right.record.at - left.record.at)
    .slice(0, limit)
}

/** Whether a new record of the same subject replaces an existing one. */
function replaces(existing, intent) {
  if (Math.abs(intent.at - existing.at) > REDECLARE_WINDOW_MS) return false
  // Two different sessions that genuinely share a goal are two precedents.
  if (existing.sessionId.length > 0 && existing.sessionId !== intent.sessionId) return false
  return true
}

/** Base class for the process-wide memory owners (runtime + question bridge). */
export class MemoryStore {
  /**
   * @param {{ path: string, maxRecords: number, warn?: (message: string) => void }} options - resolved config.
   */
  constructor(options) {
    this.path = options.path
    this.maxRecords = options.maxRecords
    this.warn = options.warn ?? (() => {})
    this.document = readMemory(this.path, { warn: this.warn })
  }

  get enabled() {
    return this.path.length > 0
  }

  /** @returns {readonly object[]} recent intents, newest first. */
  recentIntents(limit = 20) {
    return [...this.document.intents].sort((a, b) => b.at - a.at).slice(0, limit)
  }

  /** @returns {readonly object[]} recent answered questions, newest first. */
  recentQuestions(limit = 20) {
    return [...this.document.questions].sort((a, b) => b.at - a.at).slice(0, limit)
  }

  /**
   * Precedents for one goal or question, newest similarity winner first.
   *
   * @param {string} text - goal (intents) or question text (questions).
   * @param {'intent' | 'question'} kind - which list to search.
   * @param {{ minimum?: number, limit?: number }} [options] - matching bounds.
   * @returns {Array<object>} matching records.
   */
  similar(text, kind, options = {}) {
    const minimum = options.minimum ?? (kind === 'intent' ? 0.3 : 0.55)
    const limit = options.limit ?? 3
    const records = kind === 'intent' ? this.document.intents : this.document.questions
    return rank(records, text, kind === 'intent' ? 'goal' : 'question', minimum, limit).map((entry) => entry.record)
  }

  /**
   * Insert one intent, collapsing a re-declaration of the same goal.
   *
   * A near-identical goal replaces the older record instead of accumulating
   * duplicates, but only when the older record is recent or from the same
   * session: two different sessions genuinely declaring the same goal are two
   * precedents, not one.
   *
   * @param {object} record - normalized intent record without `kind`.
   */
  addIntent(record) {
    const intent = normalizeIntent({ kind: 'intent', ...record })
    if (intent === undefined) return
    this.document.intents = this.document.intents.filter((existing) => {
      if (similarity(existing.goal, intent.goal) < 0.9) return true
      return !replaces(existing, intent)
    })
    this.document.intents.push(intent)
  }

  /**
   * Insert one answered question, deduplicating near-identical wording.
   *
   * @param {object} record - normalized question record without `kind`.
   */
  addQuestion(record) {
    const question = normalizeQuestion({ kind: 'question', ...record })
    if (question === undefined) return
    this.document.questions = this.document.questions.filter((existing) => {
      if (similarity(existing.question, question.question) < 0.9) return true
      return !replaces(existing, question)
    })
    this.document.questions.push(question)
  }

  /** Apply the capacity bound and persist; failures are reported, never thrown at the caller. */
  save() {
    if (!this.enabled) return
    this.document.intents = [...this.document.intents].sort((a, b) => a.at - b.at).slice(-this.maxRecords)
    this.document.questions = [...this.document.questions].sort((a, b) => a.at - b.at).slice(-this.maxRecords)
    try {
      writeMemory(this.path, this.document)
    } catch (error) {
      this.warn(`clarify memory could not be written to ${this.path}: ${String(error?.message ?? error)}`)
    }
  }

  /** Forget every record. */
  clear() {
    this.document = emptyMemory()
    this.save()
  }

  /**
   * Forget one record by id.
   *
   * @param {string} id - record id.
   * @returns {boolean} whether a record was removed.
   */
  forget(id) {
    const before = this.document.intents.length + this.document.questions.length
    this.document.intents = this.document.intents.filter((record) => record.id !== id)
    this.document.questions = this.document.questions.filter((record) => record.id !== id)
    const removed = before !== this.document.intents.length + this.document.questions.length
    if (removed) this.save()
    return removed
  }
}
