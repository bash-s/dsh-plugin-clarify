import assert from 'node:assert/strict'
import test from 'node:test'
import { MemoryStore } from '../lib/memory.js'
import { QuestionBridge, answerBatchOf, enrichQuestion, enrichQuestions, stripHint } from '../lib/questions.js'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function store() {
  return new MemoryStore({ path: join(mkdtempSync(join(tmpdir(), 'clarify-q-')), 'memory.json'), maxRecords: 20 })
}

test('enrichQuestion keeps options and wording, adds a display hint', () => {
  const question = { id: 'q', question: 'Delete the migrations?', options: [{ label: 'Yes' }, { label: 'No' }] }
  const enriched = enrichQuestion(question, { selected: ['No'], custom: 'archive instead' })
  assert.equal(enriched.question, question.question)
  assert.deepEqual(enriched.options, question.options)
  assert.match(enriched.detail, /archive instead/)
})

test('enrichQuestion is a no-op without a recorded decision', () => {
  const question = { id: 'q', question: 'Which mode?' }
  assert.equal(enrichQuestion(question, { selected: [] }), question)
})

test('enrichQuestions only rewrites questions with a close precedent', () => {
  const memory = store()
  memory.addQuestion({ id: '1', question: 'Should I delete the migrations directory?', options: [], selected: ['No, archive it'], at: 1 })
  const result = enrichQuestions([
    { id: 'a', question: 'Should I delete the migrations directory?' },
    { id: 'b', question: 'Which color should the button be?' },
  ], memory)
  assert.ok(result)
  assert.match(result.questions[0].detail, /No, archive it/)
  assert.equal(result.questions[1], result.questions[1])
  assert.equal(enrichQuestions([{ id: 'b', question: 'Which color should the button be?' }], memory), undefined)
})

test('stripHint removes the injected note', () => {
  const enriched = enrichQuestion({ id: 'q', question: 'Delete it?', detail: 'Files: 3' }, { selected: ['No'] })
  assert.equal(stripHint(enriched.detail), 'Files: 3')
  const bare = enrichQuestion({ id: 'q', question: 'Delete it?' }, { selected: ['No'] })
  assert.equal(stripHint(bare.detail), '')
})

test('answerBatchOf reads a canonical batch and ignores malformed items', () => {
  const batch = answerBatchOf({ answers: [{ id: 'a', selected: ['x'], custom: 'y' }, { nope: true }] })
  assert.deepEqual(batch, [{ id: 'a', selected: ['x'], custom: 'y' }])
  assert.equal(answerBatchOf({ pending: true }), undefined)
  assert.equal(answerBatchOf(undefined), undefined)
})

test('the bridge records the original wording, not the hint', () => {
  const memory = store()
  const bridge = new QuestionBridge({ store: () => memory })
  bridge.track('agent-1', [{
    id: 'confirm',
    question: 'Delete the migrations?',
    detail: 'Files: 3\n\nLast time you resolved a similar decision you chose: No',
    options: [{ label: 'Yes' }, { label: 'No' }],
  }])
  assert.equal(bridge.settle('agent-1', { answers: [{ id: 'confirm', selected: ['No'] }] }), true)
  const [record] = memory.recentQuestions()
  assert.equal(record.question, 'Delete the migrations?')
  assert.deepEqual(record.selected, ['No'])
  // A second settle for the same question is a no-op: the entry was consumed.
  assert.equal(bridge.settle('agent-1', { answers: [{ id: 'confirm', selected: ['No'] }] }), false)
})

test('skipped answers are not recorded', () => {
  const memory = store()
  const bridge = new QuestionBridge({ store: () => memory })
  bridge.track('agent-1', [{ id: 'q', question: 'Which one?' }])
  assert.equal(bridge.settle('agent-1', { answers: [{ id: 'q', selected: [] }] }), false)
  assert.equal(memory.recentQuestions().length, 0)
})

test('a failure batch or an unknown id is ignored', () => {
  const memory = store()
  const bridge = new QuestionBridge({ store: () => memory })
  bridge.track('agent-1', [{ id: 'q', question: 'Which one?' }])
  assert.equal(bridge.settle('agent-1', { answers: [{ id: 'other', selected: ['x'] }] }), false)
  assert.equal(bridge.settle('agent-2', { answers: [{ id: 'q', selected: ['x'] }] }), false)
})
