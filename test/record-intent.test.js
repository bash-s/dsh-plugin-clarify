import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { MemoryStore } from '../lib/memory.js'
import { IntentBook } from '../lib/state.js'
import {
  createRecordIntentTool,
  executeRecordIntent,
  formatPrecedents,
  intentQuestion,
  readIntentArguments,
  renderDeclaration,
  renderRecordIntent,
} from '../tools/record-intent.js'

function memory() {
  return new MemoryStore({ path: join(mkdtempSync(join(tmpdir(), 'clarify-intent-')), 'memory.json'), maxRecords: 20 })
}

function book() {
  const state = new IntentBook()
  state.create('agent-1')
  return state
}

test('readIntentArguments validates the declaration', () => {
  assert.ok(readIntentArguments(undefined).issues)
  assert.ok(readIntentArguments({ mode: 'execute' }).issues)
  assert.ok(readIntentArguments({ goal: 'x', mode: 'wish' }).issues)
  assert.ok(readIntentArguments({ goal: 'x', mode: 'ask' }).issues, 'ask needs options')
  assert.ok(readIntentArguments({ goal: 'x', mode: 'object' }).issues, 'object needs a conflict')
  assert.ok(readIntentArguments({ goal: 'x', mode: 'ask', options: [{ label: 'a' }, { label: 'b' }] }).value)
})

test('readIntentArguments trims, bounds, and drops empty list entries', () => {
  const parsed = readIntentArguments({
    goal: '  do the thing  ',
    mode: 'execute',
    out_of_scope: ['  ', 'mobile'],
    assumptions: ['keep tests'],
  })
  assert.equal(parsed.value.goal, 'do the thing')
  assert.deepEqual(parsed.value.outOfScope, ['mobile'])
  assert.deepEqual(parsed.value.assumptions, ['keep tests'])
})

test('execute mode stores the intent and opens the gate', async () => {
  const state = book()
  const store = memory()
  const output = await executeRecordIntent(
    readIntentArguments({ goal: 'trim the repo', mode: 'execute', out_of_scope: ['docs'] }).value,
    { agentId: 'agent-1', state, store },
  )
  assert.equal(output.status, 'active')
  assert.equal(state.hasActive('agent-1'), true)
  assert.equal(store.recentIntents().length, 1)
  assert.match(output.summary, /trim the repo/)
})

test('ask mode presents options and records the user decision', async () => {
  const state = book()
  const store = memory()
  const asked = []
  const output = await executeRecordIntent(
    readIntentArguments({
      goal: 'speed up the page',
      mode: 'ask',
      options: [{ label: 'Optimize bundle (Recommended)' }, { label: 'Add caching' }],
    }).value,
    {
      agentId: 'agent-1',
      state,
      store,
      ask: async (request) => {
        asked.push(request)
        return { answers: [{ id: 'clarify-intent', selected: ['Optimize bundle (Recommended)'] }] }
      },
    },
  )
  assert.equal(asked.length, 1)
  assert.equal(asked[0].questions.length, 1)
  assert.equal(asked[0].questions[0].options.length, 3, 'two options plus the free-form escape')
  assert.equal(asked[0].questions[0].detail.includes('speed up the page'), true)
  assert.equal(output.status, 'active')
  assert.equal(output.decision, 'Optimize bundle (Recommended)')
  assert.equal(state.active('agent-1').mode, 'execute')
  assert.equal(store.recentIntents()[0].decision, 'Optimize bundle (Recommended)')
})

test('ask mode without an answerer stores the declaration and reports why', async () => {
  const state = book()
  const output = await executeRecordIntent(
    readIntentArguments({ goal: 'x task', mode: 'ask', options: [{ label: 'a' }, { label: 'b' }] }).value,
    { agentId: 'agent-1', state, store: memory(), ask: undefined },
  )
  assert.equal(output.status, 'ask_unavailable')
  assert.match(output.summary, /child agents cannot ask/)
})

test('ask mode failure does not throw', async () => {
  const state = book()
  const output = await executeRecordIntent(
    readIntentArguments({ goal: 'x task', mode: 'ask', options: [{ label: 'a' }, { label: 'b' }] }).value,
    {
      agentId: 'agent-1',
      state,
      store: memory(),
      ask: async () => {
        throw new Error('no answerer')
      },
    },
  )
  assert.equal(output.status, 'ask_unavailable')
  assert.match(output.summary, /no answerer/)
})

test('a skipped question keeps the decision open', async () => {
  const state = book()
  const output = await executeRecordIntent(
    readIntentArguments({ goal: 'x task', mode: 'ask', options: [{ label: 'a' }, { label: 'b' }] }).value,
    { agentId: 'agent-1', state, store: memory(), ask: async () => ({ answers: [{ id: 'clarify-intent', selected: [] }] }) },
  )
  assert.equal(output.status, 'needs_decision')
  assert.match(output.summary, /skipped/)
})

test('object mode asks about the conflict', () => {
  const question = intentQuestion({
    goal: 'delete migrations',
    outOfScope: [],
    assumptions: [],
    mode: 'object',
    conflict: 'migrations are required for rollback',
    options: [],
  })
  assert.equal(question.id, 'clarify-conflict')
  assert.equal(question.options.length, 3)
  assert.match(question.detail, /rollback/)
  // The alternative is recommended, not the conflicting original instruction.
  assert.match(question.options[0].label, /Recommended/)
  assert.match(question.options[0].label, /alternative/i)
})

test('object mode copy follows the locale and keeps the alternative first', () => {
  const input = { goal: '删除迁移', outOfScope: [], assumptions: [], mode: 'object', conflict: '迁移用于回滚', options: [] }
  const zh = intentQuestion(input, 'zh')
  assert.equal(zh.header, '执行前确认')
  assert.match(zh.options[0].label, /采用替代方案/)
  assert.match(zh.options[0].label, /Recommended/)
  assert.match(zh.question, /冲突/)
  const en = intentQuestion(input, 'en')
  assert.equal(en.header, 'Check before I proceed')
})

test('ask mode escape hatch follows the locale', () => {
  const input = {
    goal: '加速页面',
    outOfScope: [],
    assumptions: [],
    mode: 'ask',
    conflict: '',
    options: [{ label: '拆包' }, { label: '加缓存' }],
  }
  assert.match(intentQuestion(input, 'zh').options.at(-1).label, /都不是/)
  assert.match(intentQuestion(input, 'en').options.at(-1).label, /None of these/)
})

test('an answered clarification is written to question memory', async () => {
  const state = book()
  const store = memory()
  await executeRecordIntent(
    readIntentArguments({ goal: 'continue the live test', mode: 'ask', options: [{ label: 'A' }, { label: 'B' }] }).value,
    {
      agentId: 'agent-1',
      state,
      store,
      ask: async () => ({ answers: [{ id: 'clarify-intent', selected: ['A'] }] }),
    },
  )
  assert.equal(store.recentQuestions().length, 1)
  assert.deepEqual(store.recentQuestions()[0].selected, ['A'])
  // The goal travels with the record so different ambiguities stay distinct.
  assert.match(store.recentQuestions()[0].question, /continue the live test/)
})

test('precedents surface earlier declarations for a similar goal', async () => {
  const state = book()
  const store = memory()
  store.addIntent({ goal: 'trim the repository by removing migrations', outOfScope: ['history'], assumptions: [], mode: 'execute', at: 1 })
  const tool = createRecordIntentTool({ agentId: () => 'agent-1', state, store: () => store, ask: undefined, warn: () => {} })
  const output = await tool.execute(
    { goal: 'remove migrations to trim the repository', mode: 'execute' },
    { agent: { id: 'agent-1' }, signal: new AbortController().signal },
  )
  assert.equal(output.precedents.length, 1)
  assert.equal(output.precedents[0].out_of_scope[0], 'history')
  const rendered = renderRecordIntent(output)
  assert.match(rendered[0].text, /Precedents from earlier sessions/)
})

test('the registry-ready tool carries schema, output, and execute', () => {
  const tool = createRecordIntentTool({ agentId: () => 'agent-1', state: book(), store: () => undefined, ask: undefined, warn: () => {} })
  assert.equal(tool.name, 'record_task_intent')
  assert.equal(tool.parameters.required.includes('goal'), true)
  assert.equal(typeof tool.output.render, 'function')
  assert.equal(typeof tool.execute, 'function')
})

test('the tool rejects invalid arguments with a readable error', async () => {
  const tool = createRecordIntentTool({ agentId: () => 'agent-1', state: book(), store: () => undefined, ask: undefined, warn: () => {} })
  await assert.rejects(
    () => tool.execute({ mode: 'execute' }, { signal: new AbortController().signal }),
    /goal must be a non-empty string/,
  )
})

test('renderDeclaration lists exclusions and assumptions', () => {
  const text = renderDeclaration({ goal: 'goal', outOfScope: ['a'], assumptions: [] })
  assert.match(text, /Task intent: goal/)
  assert.match(text, /Excluded: a/)
  assert.match(text, /Assumed: \(none stated\)/)
})

test('formatPrecedents bounds the entries', () => {
  const entries = formatPrecedents([
    { goal: 'x'.repeat(500), outOfScope: [], assumptions: [], mode: 'execute', at: 0 },
    { goal: 'b', outOfScope: [], assumptions: [], mode: 'execute', at: 0 },
    { goal: 'c', outOfScope: [], assumptions: [], mode: 'execute', at: 0 },
    { goal: 'd', outOfScope: [], assumptions: [], mode: 'execute', at: 0 },
  ])
  assert.equal(entries.length, 3)
  assert.equal(entries[0].goal.length, 240)
})
