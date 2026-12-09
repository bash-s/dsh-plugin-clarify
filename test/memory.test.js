import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { MemoryStore, emptyMemory, readMemory, writeMemory } from '../lib/memory.js'

function temporaryPath() {
  return join(mkdtempSync(join(tmpdir(), 'clarify-memory-')), 'memory.json')
}

test('a missing file reads as empty memory', () => {
  assert.deepEqual(readMemory(temporaryPath()), emptyMemory())
})

test('a corrupt file reads as empty memory and reports a warning', () => {
  const path = temporaryPath()
  writeFileSync(path, '{ not json', 'utf8')
  const warnings = []
  assert.deepEqual(readMemory(path, { warn: (message) => warnings.push(message) }), emptyMemory())
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /could not be read/)
})

test('malformed records are dropped, valid ones survive a round trip', () => {
  const path = temporaryPath()
  writeFileSync(path, JSON.stringify({
    version: 1,
    intents: [{ goal: 'keep me', outOfScope: ['x'], assumptions: [], mode: 'execute', at: 1 }, { nope: true }],
    questions: [{ question: 'keep?', selected: ['yes'], at: 2 }, { bad: 1 }],
  }), 'utf8')
  const document = readMemory(path)
  assert.equal(document.intents.length, 1)
  assert.equal(document.questions.length, 1)
  writeMemory(path, document)
  assert.deepEqual(readMemory(path), document)
})

test('intent deduplication keeps the newer near-identical goal in one session', () => {
  const path = temporaryPath()
  const store = new MemoryStore({ path, maxRecords: 10 })
  store.addIntent({ goal: 'optimize home page loading performance', outOfScope: [], assumptions: [], mode: 'execute', sessionId: 's1', at: 1 })
  store.addIntent({ goal: 'optimize home page loading performance', outOfScope: ['mobile'], assumptions: [], mode: 'execute', sessionId: 's1', at: 2 })
  store.save()
  assert.equal(store.recentIntents().length, 1)
  assert.deepEqual(store.recentIntents()[0].outOfScope, ['mobile'])
})

test('two sessions declaring the same goal stay separate precedents', () => {
  const path = temporaryPath()
  const store = new MemoryStore({ path, maxRecords: 10 })
  store.addIntent({ goal: 'optimize home page loading performance', outOfScope: [], assumptions: [], mode: 'execute', sessionId: 's1', at: 1 })
  store.addIntent({ goal: 'optimize home page loading performance', outOfScope: [], assumptions: [], mode: 'execute', sessionId: 's2', at: 2 })
  assert.equal(store.recentIntents().length, 2)
})

test('similar returns the closest precedent above the threshold', () => {
  const path = temporaryPath()
  const store = new MemoryStore({ path, maxRecords: 10 })
  store.addIntent({ goal: 'delete the migrations directory to slim the repo', outOfScope: ['history'], assumptions: [], mode: 'object', at: 1 })
  store.addIntent({ goal: 'make the list scroll smoothly', outOfScope: [], assumptions: [], mode: 'execute', at: 2 })
  const hits = store.similar('slim the repository by deleting migrations', 'intent')
  assert.equal(hits.length, 1)
  assert.match(hits[0].goal, /migrations/)
  assert.deepEqual(store.similar('unrelated shopping list', 'intent'), [])
})

test('save bounds the document to maxRecords, dropping the oldest', () => {
  const path = temporaryPath()
  const store = new MemoryStore({ path, maxRecords: 2 })
  const goals = [
    'archive the migration history',
    'redesign the settings panel',
    'speed up the search index',
    'rename the deployment scripts',
    'translate the release notes',
  ]
  goals.forEach((goal, index) => {
    store.addIntent({ goal, outOfScope: [], assumptions: [], mode: 'execute', sessionId: `s${index}`, at: index })
  })
  store.save()
  const saved = readMemory(path)
  assert.equal(saved.intents.length, 2)
  assert.deepEqual(saved.intents.map((record) => record.goal), ['rename the deployment scripts', 'translate the release notes'])
})

test('a write failure is reported once and never thrown', () => {
  const warnings = []
  // A path whose parent cannot be created (an existing file used as a directory).
  const blocker = temporaryPath()
  writeFileSync(blocker, 'not a directory', 'utf8')
  const store = new MemoryStore({ path: join(blocker, 'memory.json'), maxRecords: 5, warn: (message) => warnings.push(message) })
  assert.equal(store.enabled, true)
  store.addIntent({ goal: 'x task', outOfScope: [], assumptions: [], mode: 'execute', at: 1 })
  assert.doesNotThrow(() => store.save())
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /could not be written/)
})

test('forget removes one record and clear empties the store', () => {
  const path = temporaryPath()
  const store = new MemoryStore({ path, maxRecords: 10 })
  store.addIntent({ goal: 'task one alpha', outOfScope: [], assumptions: [], mode: 'execute', at: 1 })
  store.addQuestion({ id: 'q1', question: 'which one?', options: [], selected: ['a'], at: 2 })
  const intentId = store.recentIntents()[0].id
  assert.equal(store.forget(intentId), true)
  assert.equal(store.recentIntents().length, 0)
  assert.equal(store.forget('missing-id'), false)
  store.clear()
  assert.equal(readFileSync(path, 'utf8').includes('q1'), false)
})
