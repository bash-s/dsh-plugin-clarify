/**
 * dsh-plugin-clarify — a clarification gate for DeepSeek Harness.
 *
 * Three layers cooperate:
 *
 * - **Prompt**: a system-prompt section states the protocol (declare intent,
 *   ask with options, object with evidence, budget interruptions, use memory).
 * - **Mechanism**: `record_task_intent` records the model's reading of the
 *   current instruction — and turns an ambiguous or conflicting reading into a
 *   structured user question — while `tools/pre-execute` refuses irreversible
 *   calls until that declaration exists. The gate does not depend on the model
 *   remembering to ask.
 * - **Memory**: declared intents and settled question batches persist across
 *   sessions, so a resolved ambiguity becomes a stated assumption instead of a
 *   repeated interruption.
 *
 * Registration placement follows what the live Host actually delivers:
 * `tools/pre-execute` is agent-scoped, so it is attached to the agent's own
 * context; `tools/result`, `user-questions/request`, `approval/request`, and
 * `session/event` are observed globally and filtered by the live agent
 * registry, because their dispatch does not carry the same scope key.
 *
 * The package has no runtime dependencies: it uses only public Host services
 * (`tools`, `systemPrompt`, `agents`, optional `userQuestions`) and Node
 * built-ins.
 */

import { homedir } from 'node:os'
import { join } from 'node:path'
import { Config } from './lib/config.js'
import { PROTOCOL_SECTION, protocolText } from './lib/protocol.js'
import { MemoryStore } from './lib/memory.js'
import { IntentBook } from './lib/state.js'
import { QuestionBridge, enrichQuestions } from './lib/questions.js'
import { approvalReason, compileRules, denialMessage, describeCall, isExempt, matchGate } from './lib/gate.js'
import { similarity } from './lib/text.js'
import { createRecordIntentTool } from './tools/record-intent.js'

/** Required services: without the prompt registry and tool registry the plugin stays inert. */
export const inject = ['tools', 'systemPrompt']

/** The Cordis row validates this plugin's config through this Standard Schema. */
export { Config }

/** Ledger entries older than this stop exempting a near-duplicate command. */
const LEDGER_TTL_MS = 30 * 60 * 1000
/** Maximum remembered successful gated calls per agent. */
const LEDGER_LIMIT = 20
/** Similarity above which a retried command is treated as the same action already allowed. */
const LEDGER_SIMILARITY = 0.92

/** Resolve the default memory path from the DSH home directory. */
function defaultMemoryPath() {
  const home = process.env.DSH_HOME
  const base = typeof home === 'string' && home.trim().length > 0 ? home : join(homedir(), '.dsh')
  return join(base, 'plugin-data', 'dsh-plugin-clarify', 'memory.json')
}

/** Best-effort diagnostic sink for a plugin without a logger dependency. */
function makeWarn(ctx) {
  return (message) => {
    try {
      if (typeof ctx?.logger?.warn === 'function') ctx.logger.warn(message)
      else console.warn(`[clarify] ${message}`)
    } catch {
      // Diagnostics must never break a turn.
    }
  }
}

/**
 * Plugin entry point.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {object} config - resolved config from {@link Config}.
 * @returns {(() => void) | undefined} disposer for agent-scoped registrations.
 */
export function apply(ctx, config) {
  if (!config.enabled) return undefined
  const warn = makeWarn(ctx)
  const state = new IntentBook()
  const memoryPath = config.memory.enabled
    ? (config.memory.path.trim().length > 0 ? config.memory.path : defaultMemoryPath())
    : ''
  const store = config.memory.enabled
    ? new MemoryStore({ path: memoryPath, maxRecords: config.memory.maxRecords, warn })
    : undefined
  const questions = new QuestionBridge({ store: () => store })
  const rules = compileRules(config.gate)
  const gateMode = config.gate.mode
  const gateEnabled = gateMode !== 'off'
  const locale = config.questions.locale

  // Layer 1: the protocol text. Global, and it carries no per-agent state.
  if (config.prompt.enabled) {
    ctx.effect(() => ctx.systemPrompt.section({
      name: PROTOCOL_SECTION,
      order: 700,
      text: protocolText({ prefix: config.prompt.prefix }),
      // The text contains no `{{variable}}` references.
      interpolate: false,
    }))
  }

  /** Per-agent gate bookkeeping. */
  const agentScopes = new Map()

  /** The gate decision for one pending call, or undefined to allow it. */
  const gateDecision = (agentId, exec) => {
    if (!gateEnabled || isExempt(config.gate.exemptTools, exec.name)) return undefined
    const call = { name: exec.name, arguments: exec.arguments }
    const rule = matchGate(rules, call)
    if (rule === undefined) return undefined
    if (state.active(agentId) !== undefined) return undefined

    const scope = agentScopes.get(agentId)
    const text = describeCall(call, 1024)
    if (scope !== undefined) {
      const now = Date.now()
      scope.ledger = scope.ledger.filter((entry) => now - entry.at < LEDGER_TTL_MS).slice(-LEDGER_LIMIT)
      // The same action already ran successfully for this instruction: the
      // earlier gate pass is still valid, so reconnaissance retries of a
      // read-only command do not need a second declaration.
      const known = scope.ledger.some((entry) => entry.name === exec.name && similarity(entry.text, text) >= LEDGER_SIMILARITY)
      if (known) return undefined
    }

    if (gateMode === 'ask') {
      const reason = approvalReason({ rule, call, intent: state.last(agentId), locale })
      if (scope !== undefined) scope.pendingApproval = reason
      return { kind: 'ask', reason }
    }
    return { kind: 'deny', reason: denialMessage({ rule, call, stale: state.last(agentId), locale }) }
  }

  /** Ask the user through whatever answerer is composed for this profile. */
  const askFor = async (request) => {
    const service = ctx.get('userQuestions')
    if (service === undefined) throw new Error('user questions are not available in this profile')
    return service.ask(request)
  }

  /** Observe the messages of one agent's session. */
  const observeSessionEvent = (session, event) => {
    const agentId = session?.id
    if (typeof agentId !== 'string' || !agentScopes.has(agentId)) return
    try {
      if (event.type === 'turn/start') state.enterTurn(agentId, event.data.turn)
      else if (event.type === 'user/message') state.observeUserMessage(agentId, event.data.source?.kind)
    } catch (error) {
      warn(`clarify: session event handling failed: ${String(error?.message ?? error)}`)
    }
  }

  /** Record a finished call: question memory, or the near-duplicate ledger. */
  const observeToolResult = (exec, result) => {
    const owner = exec.agent?.id
    if (typeof owner !== 'string' || !agentScopes.has(owner)) return
    try {
      if (exec.name === 'ask_user_question') {
        if (result.isError !== true) questions.settle(owner, result.value)
        return
      }
      const current = agentScopes.get(owner)
      if (current === undefined || result.isError === true) return
      if (matchGate(rules, { name: exec.name, arguments: exec.arguments }) === undefined) return
      current.ledger.push({ name: exec.name, text: describeCall({ name: exec.name, arguments: exec.arguments }, 1024), at: Date.now() })
    } catch (error) {
      warn(`clarify: tool result handling failed: ${String(error?.message ?? error)}`)
    }
  }

  /** Add memory hints to a question batch, or pass it through untouched. */
  const observeQuestions = (request, next) => {
    const owner = request.agent?.id
    if (typeof owner !== 'string' || !agentScopes.has(owner)) return next()
    try {
      if (config.questions.memoryHints && store !== undefined) {
        const enriched = enrichQuestions(request.questions, store, locale)
        if (enriched !== undefined) {
          questions.track(owner, enriched.questions)
          // The waterfall cannot replace the request object, so the batch is
          // rewritten in place when the request is writable. A frozen request
          // keeps the unenriched batch: the hint is presentation only.
          try {
            request.questions = enriched.questions
          } catch {
            questions.track(owner, request.questions)
          }
          return next()
        }
      }
      questions.track(owner, request.questions)
    } catch (error) {
      warn(`clarify: question enrichment failed: ${String(error?.message ?? error)}`)
    }
    return next()
  }

  /** Put the declared intent and matched rule inside a gated approval card. */
  const observeApproval = (request, next) => {
    if (!config.questions.approvalContext) return next()
    const owner = request.agent?.id
    if (typeof owner !== 'string') return next()
    const current = agentScopes.get(owner)
    const context = current?.pendingApproval
    if (current === undefined || context === undefined) return next()
    current.pendingApproval = undefined
    try {
      // Same in-place rule as the question batch: show the declared intent
      // inside the approval card when the request allows it.
      request.reason = request.reason === undefined ? context : `${request.reason}\n\n${context}`
    } catch {
      // A frozen request keeps the original reason.
    }
    return next()
  }

  // Global observers: each filters by the live agent registry. Registering
  // these on the plugin context keeps them receiving events regardless of how
  // an event's scope carrier is built.
  ctx.effect(() => {
    const offs = [
      ctx.on('session/event', observeSessionEvent),
      ctx.on('tools/result', observeToolResult),
      ctx.on('user-questions/request', observeQuestions),
      ctx.on('approval/request', observeApproval),
    ]
    return () => {
      for (const off of offs) {
        try {
          off()
        } catch {
          // Already removed with the plugin.
        }
      }
    }
  })

  /**
   * Attach the tool and the gate to one live agent.
   *
   * Called from `agent/created` and, at plugin start, for every agent that
   * already exists — otherwise a configuration reload would silently remove the
   * gate from running sessions until they are recreated.
   *
   * @param {string} agentId - live session/agent id.
   * @param {object | undefined} agentCtx - the agent's registration context.
   */
  const attachAgent = (agentId, agentCtx) => {
    if (typeof agentId !== 'string' || agentScopes.has(agentId)) return
    state.create(agentId)
    const scope = { dispose: () => {}, ledger: [], pendingApproval: undefined }
    agentScopes.set(agentId, scope)
    if (agentCtx === undefined || typeof agentCtx.effect !== 'function' || typeof agentCtx.on !== 'function') {
      // The gate and the tool are attached to the agent context in the live
      // Host. A profile that hides it keeps the global observers above (memory,
      // questions, approvals) but cannot gate this agent, so say so once.
      warn('clarify: the live agent exposed no registration context; the irreversible-action gate is inactive for this agent')
      return
    }

    // One agent-scoped effect owns the tool and the gate; the disposer is also
    // kept here so plugin unload and agent disposal both clean up. A failure to
    // attach must never reject `agent/created` and break agent creation.
    let disposer
    try {
      disposer = agentCtx.effect(() => {
        const offs = [
          agentCtx.tools.register(createRecordIntentTool({
            agentId: () => agentId,
            state,
            store: () => store,
            ask: askFor,
            warn,
            locale,
          })),
          agentCtx.on('tools/pre-execute', async (exec, next) => {
            const decision = gateDecision(exec.agent?.id ?? agentId, exec)
            return decision ?? next()
          }),
        ]
        return () => {
          for (const off of offs) {
            try {
              off()
            } catch (error) {
              warn(`clarify: registration cleanup failed: ${String(error?.message ?? error)}`)
            }
          }
        }
      })
    } catch (error) {
      warn(`clarify: could not attach the gate to agent "${agentId}": ${String(error?.message ?? error)}`)
      return
    }
    scope.dispose = typeof disposer === 'function' ? disposer : () => {}
  }

  ctx.on('agent/created', function onAgentCreated(payload) {
    const agentId = payload.agent?.id
    if (typeof agentId !== 'string') return
    // The live agent object exposes its own registration boundary; the event
    // payload and `this` carry only routing identity.
    const agentCtx = payload?.agent?.ctx ?? ctx.get('agents')?.get?.(agentId)?.ctx
    attachAgent(agentId, agentCtx)
  })

  // A reload (configuration change, plugin update) re-runs `apply` without
  // replaying `agent/created`, so adopt every agent that is already live.
  try {
    const liveAgents = ctx.get('agents')?.list?.() ?? []
    for (const agent of liveAgents) attachAgent(agent.id, agent.ctx)
  } catch (error) {
    warn(`clarify: could not adopt existing agents: ${String(error?.message ?? error)}`)
  }

  ctx.on('agent/disposed', (payload) => {
    const agentId = payload.agent?.id
    if (typeof agentId !== 'string') return
    const scope = agentScopes.get(agentId)
    if (scope !== undefined) {
      try {
        scope.dispose()
      } catch (error) {
        warn(`clarify: agent cleanup failed: ${String(error?.message ?? error)}`)
      }
      agentScopes.delete(agentId)
    }
    state.dispose(agentId)
    questions.dispose(agentId)
  })

  return () => {
    for (const scope of agentScopes.values()) {
      try {
        scope.dispose()
      } catch {
        // Already disposed with its agent.
      }
    }
    agentScopes.clear()
  }
}
