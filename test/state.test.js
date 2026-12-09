import assert from 'node:assert/strict'
import test from 'node:test'
import { IntentBook } from '../lib/state.js'

test('a fresh agent has no active intent', () => {
  const book = new IntentBook()
  book.create('agent-1')
  assert.equal(book.hasActive('agent-1'), false)
  assert.equal(book.active('agent-1'), undefined)
})

test('declare opens the gate and records the turn', () => {
  const book = new IntentBook()
  book.create('agent-1')
  book.enterTurn('agent-1', 7)
  const record = book.declare('agent-1', { goal: 'trim the repo', outOfScope: ['docs'], assumptions: ['keep tests'], mode: 'execute' })
  assert.equal(book.hasActive('agent-1'), true)
  assert.equal(book.active('agent-1').id, record.id)
  assert.equal(record.turn, 7)
  assert.deepEqual(record.outOfScope, ['docs'])
  assert.equal(record.status, 'active')
})

test('a new human instruction makes the declaration stale but keeps it readable', () => {
  const book = new IntentBook()
  book.create('agent-1')
  book.declare('agent-1', { goal: 'first task', outOfScope: [], assumptions: [], mode: 'execute' })
  assert.equal(book.observeUserMessage('agent-1', 'user'), true)
  assert.equal(book.hasActive('agent-1'), false)
  assert.equal(book.last('agent-1').goal, 'first task')
})

test('injected context does not invalidate an active declaration', () => {
  const book = new IntentBook()
  book.create('agent-1')
  book.declare('agent-1', { goal: 'first task', outOfScope: [], assumptions: [], mode: 'execute' })
  assert.equal(book.observeUserMessage('agent-1', 'system-prompt'), false)
  assert.equal(book.observeUserMessage('agent-1', undefined), false)
  assert.equal(book.hasActive('agent-1'), true)
})

test('a second instruction with no active declaration changes nothing', () => {
  const book = new IntentBook()
  book.create('agent-1')
  assert.equal(book.observeUserMessage('agent-1', 'user'), false)
  assert.equal(book.last('agent-1'), undefined)
})

test('decide records the decision and re-opens the gate as execute', () => {
  const book = new IntentBook()
  book.create('agent-1')
  book.declare('agent-1', { goal: 'unclear task', outOfScope: [], assumptions: [], mode: 'ask' })
  book.decide('agent-1', 'Option B')
  assert.equal(book.hasActive('agent-1'), true)
  assert.equal(book.last('agent-1').decision, 'Option B')
  assert.equal(book.last('agent-1').mode, 'execute')
})

test('dispose forgets an agent and later access starts clean', () => {
  const book = new IntentBook()
  book.create('agent-1')
  book.declare('agent-1', { goal: 'task', outOfScope: [], assumptions: [], mode: 'execute' })
  book.dispose('agent-1')
  assert.equal(book.hasActive('agent-1'), false)
})
