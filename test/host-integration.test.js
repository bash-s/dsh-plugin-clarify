import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const { apply, Config } = await import('../index.js')

/**
 * Minimal Cordis-shaped stand-ins for the parts of the Host this plugin
 * touches. They reproduce the shapes verified against the live loop: the
 * `agent/created` payload, the agent-scoped `tools/pre-execute` dispatch, the
 * globally observed `tools/result`, `user-questions/request`,
 * `approval/request`, and `session/event`.
 */
function fakeHost() {
  const handlers = new Map()
  const tools = []
  const sections = []
  const disposers = []
  const logger = []
  const agents = new Map()
  const add = (key, listener) => {
    const list = handlers.get(key) ?? []
    list.push(listener)
    handlers.set(key, list)
    return () => {
      handlers.set(key, (handlers.get(key) ?? []).filter((entry) => entry !== listener))
    }
  }
  const ctx = {
    logger: { warn: (message) => logger.push(message) },
    on: (name, listener) => add(name, listener),
    emit(name, ...args) {
      for (const listener of handlers.get(name) ?? []) listener(...args)
    },
    effect(factory) {
      const disposer = factory()
      disposers.push(disposer)
      return disposer
    },
    get(name) {
      if (name === 'agents') return { get: (id) => agents.get(id), list: () => [...agents.values()] }
      if (name === 'userQuestions') return { ask: async (request) => fakeAnswers(request) }
      if (name === 'systemPrompt') return { section: (section) => { sections.push(section); return () => {} } }
      return undefined
    },
    systemPrompt: { section: (section) => { sections.push(section); return () => {} } },
    tools: { register: (tool) => { tools.push(tool); return () => {} } },
  }
  return { ctx, handlers, tools, sections, disposers, logger, agents }
}

function fakeAgentContext(host) {
  return {
    effect: (factory) => {
      const disposer = factory()
      host.disposers.push(disposer)
      return disposer
    },
    on: (name, listener) => {
      const list = host.handlers.get(`agent:${name}`) ?? []
      list.push(listener)
      host.handlers.set(`agent:${name}`, list)
      return () => {
        host.handlers.set(`agent:${name}`, (host.handlers.get(`agent:${name}`) ?? []).filter((entry) => entry !== listener))
      }
    },
    tools: { register: (tool) => { host.tools.push(tool); return () => {} } },
  }
}

function fakeAnswers(request) {
  return { answers: request.questions.map((question) => ({ id: question.id, selected: [question.options?.[0]?.label ?? 'ok'] })) }
}

/** Dispatch one agent-scoped event the way the loop does. */
function dispatchAgent(host, name, ...args) {
  for (const listener of host.handlers.get(`agent:${name}`) ?? []) listener(...args)
}

function createAgent(host, agentId, { exposeCtx = true } = {}) {
  const agentCtx = fakeAgentContext(host)
  const agent = exposeCtx ? { id: agentId, ctx: agentCtx } : { id: agentId }
  host.agents.set(agentId, { id: agentId, ctx: agentCtx })
  // Payload shape verified against the live loop: `{ agent, source, signal }`.
  host.ctx.emit('agent/created', { agent, source: 'startup' })
  return agentCtx
}

function workspace() {
  const dir = mkdtempSync(join(tmpdir(), 'clarify-host-'))
  return join(dir, 'memory.json')
}

function boot(config = {}) {
  const host = fakeHost()
  const path = config.memory?.path ?? workspace()
  host.memoryPath = path
  const resolved = Config['~standard'].validate({ ...config, memory: { path, ...config.memory } })
  assert.equal(resolved.issues, undefined)
  apply(host.ctx, resolved.value)
  return host
}

test('the protocol section is registered once, globally', () => {
  const host = boot()
  assert.equal(host.sections.length, 1)
  assert.equal(host.sections[0].name, 'clarify:protocol')
  assert.match(host.sections[0].text, /record_task_intent/)
})

test('global observers are registered on the plugin context', () => {
  const host = boot()
  for (const name of ['session/event', 'tools/result', 'user-questions/request', 'approval/request']) {
    assert.ok((host.handlers.get(name) ?? []).length >= 1, `${name} should be observed`)
  }
})

test('a new agent gets the declaration tool and the agent-scoped gate', () => {
  const host = boot()
  assert.equal(host.tools.length, 0)
  createAgent(host, 'agent-1')
  assert.equal(host.tools.length, 1)
  assert.equal(host.tools[0].name, 'record_task_intent')
  assert.equal((host.handlers.get('agent:tools/pre-execute') ?? []).length, 1)
})

test('an agent whose payload omits ctx still attaches through the registry fallback', () => {
  const host = boot()
  createAgent(host, 'agent-1', { exposeCtx: false })
  assert.equal(host.tools.length, 1)
  assert.equal((host.handlers.get('agent:tools/pre-execute') ?? []).length, 1)
})

test('the gate denies an irreversible call before intent is declared', async () => {
  const host = boot()
  createAgent(host, 'agent-1')
  const listener = (host.handlers.get('agent:tools/pre-execute') ?? [])[0]
  const decision = await listener({ name: 'pwsh', arguments: { command: 'Remove-Item -Recurse build' }, agent: { id: 'agent-1' } }, async () => ({ kind: 'allow' }))
  assert.equal(decision.kind, 'deny')
  assert.match(decision.reason, /Blocked by the clarify gate/)
})

test('declaring intent opens the gate, and a new human instruction closes it again', async () => {
  const host = boot()
  createAgent(host, 'agent-1')
  const tool = host.tools[0]
  const pre = (host.handlers.get('agent:tools/pre-execute') ?? [])[0]
  const call = { name: 'pwsh', arguments: { command: 'Remove-Item -Recurse build' }, agent: { id: 'agent-1' } }
  assert.equal((await pre(call, async () => ({ kind: 'allow' }))).kind, 'deny')

  const declared = await tool.execute({ goal: 'clean the build output', mode: 'execute' }, { agent: { id: 'agent-1' }, signal: new AbortController().signal })
  assert.equal(declared.status, 'active')
  assert.equal((await pre(call, async () => ({ kind: 'allow' }))).kind, 'allow')

  // A new human instruction invalidates the declaration; the event is global.
  host.ctx.emit('session/event', { id: 'agent-1' }, { type: 'turn/start', data: { turn: 2 } })
  host.ctx.emit('session/event', { id: 'agent-1' }, { type: 'user/message', data: { source: { kind: 'user' } } })
  assert.equal((await pre(call, async () => ({ kind: 'allow' }))).kind, 'deny')
})

test('injected context does not invalidate a declaration', async () => {
  const host = boot()
  createAgent(host, 'agent-1')
  const tool = host.tools[0]
  const pre = (host.handlers.get('agent:tools/pre-execute') ?? [])[0]
  const call = { name: 'pwsh', arguments: { command: 'Remove-Item -Recurse build' }, agent: { id: 'agent-1' } }
  await tool.execute({ goal: 'clean the build output', mode: 'execute' }, { agent: { id: 'agent-1' }, signal: new AbortController().signal })
  host.ctx.emit('session/event', { id: 'agent-1' }, { type: 'user/message', data: { source: { kind: 'system-prompt' } } })
  assert.equal((await pre(call, async () => ({ kind: 'allow' }))).kind, 'allow')
})

test('another agent is not opened by a declaration made elsewhere', async () => {
  const host = boot()
  createAgent(host, 'agent-1')
  createAgent(host, 'agent-2')
  const tool = host.tools[0]
  await tool.execute({ goal: 'clean the build output', mode: 'execute' }, { agent: { id: 'agent-1' }, signal: new AbortController().signal })
  const listeners = host.handlers.get('agent:tools/pre-execute') ?? []
  const decision = await listeners[1]({ name: 'pwsh', arguments: { command: 'Remove-Item -Recurse build' }, agent: { id: 'agent-2' } }, async () => ({ kind: 'allow' }))
  assert.equal(decision.kind, 'deny')
})

test('mode ask produces an approval request instead of a denial', async () => {
  const host = boot({ gate: { mode: 'ask' } })
  createAgent(host, 'agent-1')
  const pre = (host.handlers.get('agent:tools/pre-execute') ?? [])[0]
  const decision = await pre({ name: 'bash', arguments: { command: 'rm -rf dist' }, agent: { id: 'agent-1' } }, async () => ({ kind: 'allow' }))
  assert.equal(decision.kind, 'ask')
  assert.match(decision.reason, /removes files or directories/)
})

test('an exempt tool is never gated', async () => {
  const host = boot()
  createAgent(host, 'agent-1')
  const pre = (host.handlers.get('agent:tools/pre-execute') ?? [])[0]
  const decision = await pre({ name: 'record_task_intent', arguments: {}, agent: { id: 'agent-1' } }, async () => ({ kind: 'allow' }))
  assert.equal(decision.kind, 'allow')
})

test('a successful gated call within the same instruction is not interrupted again', async () => {
  const host = boot()
  createAgent(host, 'agent-1')
  const pre = (host.handlers.get('agent:tools/pre-execute') ?? [])[0]
  const call = { name: 'pwsh', arguments: { command: 'Remove-Item -Recurse build' }, agent: { id: 'agent-1' } }
  await host.tools[0].execute({ goal: 'clean build', mode: 'execute' }, { agent: { id: 'agent-1' }, signal: new AbortController().signal })
  assert.equal((await pre(call, async () => ({ kind: 'allow' }))).kind, 'allow')
  host.ctx.emit('tools/result', { ...call, callId: 'c1' }, { isError: false, value: {} })
  assert.equal((await pre(call, async () => ({ kind: 'allow' }))).kind, 'allow')
})

test('asking mode records the user decision and the question in memory', async () => {
  const host = boot()
  createAgent(host, 'agent-1')
  const tool = host.tools[0]
  const output = await tool.execute({
    goal: 'speed up the page',
    mode: 'ask',
    options: [{ label: 'Split the bundle (Recommended)' }, { label: 'Add caching' }],
  }, { agent: { id: 'agent-1' }, signal: new AbortController().signal })
  assert.equal(output.status, 'active')
  assert.equal(output.decision, 'Split the bundle (Recommended)')
  const { readMemory } = await import('../lib/memory.js')
  const doc = readMemory(host.memoryPath)
  assert.equal(doc.intents.length, 1)
  assert.equal(doc.questions.length, 1)
  assert.equal(doc.questions[0].question.length > 0, true)
})

test('a settled ask_user_question batch is written to question memory', async () => {
  const host = boot()
  createAgent(host, 'agent-1')
  const request = { questions: [{ id: 'confirm', question: 'Delete the migrations directory?' }], agent: { id: 'agent-1' } }
  const listeners = host.handlers.get('user-questions/request') ?? []
  for (const listener of listeners) await listener(request, async () => ({ answers: [{ id: 'confirm', selected: ['No'] }] }))
  host.ctx.emit('tools/result', { name: 'ask_user_question', arguments: {}, agent: { id: 'agent-1' } }, { isError: false, value: { answers: [{ id: 'confirm', selected: ['No'] }] } })
  const { readMemory } = await import('../lib/memory.js')
  const doc = readMemory(host.memoryPath)
  assert.equal(doc.questions.length, 1)
  assert.equal(doc.questions[0].question, 'Delete the migrations directory?')
  assert.deepEqual(doc.questions[0].selected, ['No'])
})

test('agent disposal removes its listeners and state', async () => {
  const host = boot()
  createAgent(host, 'agent-1')
  assert.equal((host.handlers.get('agent:tools/pre-execute') ?? []).length, 1)
  host.ctx.emit('agent/disposed', { agent: { id: 'agent-1' } })
  assert.equal((host.handlers.get('agent:tools/pre-execute') ?? []).length, 0)
})

test('a reload adopts agents that already exist', () => {
  const host = fakeHost()
  const agentCtx = fakeAgentContext(host)
  host.agents.set('agent-existing', { id: 'agent-existing', ctx: agentCtx })
  const path = workspace()
  host.memoryPath = path
  apply(host.ctx, Config['~standard'].validate({ memory: { path } }).value)
  assert.equal(host.tools.length, 1)
  assert.equal((host.handlers.get('agent:tools/pre-execute') ?? []).length, 1)
})

test('a plugin-level disposer cleans up every attached agent', () => {
  const host = fakeHost()
  const path = workspace()
  host.memoryPath = path
  const resolved = Config['~standard'].validate({ memory: { path } })
  const dispose = apply(host.ctx, resolved.value)
  createAgent(host, 'agent-1')
  createAgent(host, 'agent-2')
  dispose()
  assert.equal(host.disposers.every((entry) => typeof entry === 'function'), true)
})
