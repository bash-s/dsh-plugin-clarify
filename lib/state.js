/**
 * Per-agent clarification state.
 *
 * The state is deliberately small and process-local: one record per live agent
 * describing whether the *current instruction* already has a declared intent.
 * Nothing here is durable — the declared intent reaches the session log through
 * the `record_task_intent` tool result, which is what resume and fork replay.
 */

import { randomUUID } from 'node:crypto'
import { clip } from './text.js'

/**
 * @typedef {object} IntentState
 * @property {string} id - record identity, used by memory and `forget`.
 * @property {'active' | 'stale'} status - `stale` means the user sent a newer instruction after it.
 * @property {string} goal - restated objective.
 * @property {string[]} outOfScope - explicit exclusions.
 * @property {string[]} assumptions - defaults adopted.
 * @property {'execute' | 'ask' | 'object'} mode - declared intent mode at record time.
 * @property {number} at - epoch milliseconds.
 * @property {number} turn - agent turn that declared it.
 * @property {string} [decision] - what the user chose when the intent was presented as a question.
 */

export class IntentBook {
  /** @type {Map<string, {current: IntentState | undefined, turn: number, lastUserSource: string | undefined}>} */
  #agents = new Map()

  /**
   * Create the state for one newly created agent.
   *
   * @param {string} agentId - session id of the agent.
   */
  create(agentId) {
    this.#agents.set(agentId, { current: undefined, turn: 0, lastUserSource: undefined })
  }

  /**
   * Drop the state of a disposed agent.
   *
   * @param {string} agentId - session id of the agent.
   */
  dispose(agentId) {
    this.#agents.delete(agentId)
  }

  #state(agentId) {
    let state = this.#agents.get(agentId)
    if (state === undefined) {
      state = { current: undefined, turn: 0, lastUserSource: undefined }
      this.#agents.set(agentId, state)
    }
    return state
  }

  /**
   * Record that a turn opened.
   *
   * @param {string} agentId - session id.
   * @param {number} turn - opening turn number.
   */
  enterTurn(agentId, turn) {
    const state = this.#state(agentId)
    state.turn = Number.isInteger(turn) ? turn : state.turn
  }

  /**
   * Record the source of the latest user-role message in this agent's log.
   *
   * A `kind: 'user'` message is a fresh human instruction, so any declaration
   * made for the previous instruction becomes stale. Injected context
   * (`kind: 'system-prompt'`, notices, tool replies) must not invalidate it.
   *
   * @param {string} agentId - session id.
   * @param {string} sourceKind - `MessageSource.kind` of the message.
   * @returns {boolean} whether a new instruction invalidated the current intent.
   */
  observeUserMessage(agentId, sourceKind) {
    const state = this.#state(agentId)
    state.lastUserSource = sourceKind
    if (sourceKind !== 'user') return false
    if (state.current?.status !== 'active') return false
    state.current = { ...state.current, status: 'stale' }
    return true
  }

  /**
   * Whether the current instruction already has a usable declaration.
   *
   * @param {string} agentId - session id.
   * @returns {boolean} whether the gate may open.
   */
  hasActive(agentId) {
    return this.#state(agentId).current?.status === 'active'
  }

  /**
   * Read the declaration that governs the instruction being executed.
   *
   * @param {string} agentId - session id.
   * @returns {IntentState | undefined} the active declaration.
   */
  active(agentId) {
    const current = this.#state(agentId).current
    return current?.status === 'active' ? current : undefined
  }

  /**
   * Read the last declaration, including one invalidated by a newer instruction.
   *
   * @param {string} agentId - session id.
   * @returns {IntentState | undefined} the last declaration of any status.
   */
  last(agentId) {
    return this.#state(agentId).current
  }

  /**
   * Declare the intent of the current instruction and open the gate.
   *
   * @param {string} agentId - session id.
   * @param {{ goal: string, outOfScope: string[], assumptions: string[], mode: string, decision?: string }} input - declared fields.
   * @returns {IntentState} the stored state.
   */
  declare(agentId, input) {
    const state = this.#state(agentId)
    const record = {
      id: randomUUID(),
      status: 'active',
      goal: clip(input.goal, 2000),
      outOfScope: input.outOfScope.slice(0, 12),
      assumptions: input.assumptions.slice(0, 12),
      mode: input.mode,
      at: Date.now(),
      turn: state.turn,
      ...input.decision === undefined ? {} : { decision: clip(input.decision, 500) },
    }
    state.current = record
    return record
  }

  /**
   * Attach the user's decision to the active declaration.
   *
   * @param {string} agentId - session id.
   * @param {string} decision - the chosen option or typed answer.
   * @returns {IntentState | undefined} the updated declaration.
   */
  decide(agentId, decision) {
    const state = this.#state(agentId)
    if (state.current === undefined) return undefined
    state.current = { ...state.current, decision: clip(decision, 500), mode: 'execute', status: 'active' }
    return state.current
  }
}
