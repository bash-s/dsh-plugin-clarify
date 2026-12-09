import assert from 'node:assert/strict'
import test from 'node:test'
import { GATE_CATEGORIES, GATE_MODES, INTENT_MODES, validateConfig } from '../lib/config.js'

test('validateConfig fills every default', () => {
  const result = validateConfig(undefined)
  assert.ok(result.value)
  assert.equal(result.value.enabled, true)
  assert.equal(result.value.prompt.enabled, true)
  assert.equal(result.value.gate.mode, 'deny')
  assert.deepEqual(result.value.gate.defaults, ['delete', 'publish', 'destructive'])
  assert.deepEqual(result.value.gate.exemptTools, ['record_task_intent', 'ask_user_question'])
  assert.deepEqual(result.value.gate.rules, [])
  assert.equal(result.value.memory.enabled, true)
  assert.equal(result.value.memory.path, '')
  assert.equal(result.value.memory.maxRecords, 200)
  assert.equal(result.value.questions.memoryHints, true)
  assert.equal(result.value.questions.approvalContext, true)
  assert.equal(result.value.questions.locale, 'en')
})

test('validateConfig accepts a full override', () => {
  const result = validateConfig({
    enabled: false,
    prompt: { enabled: false, prefix: 'Be brief.' },
    gate: {
      mode: 'ask',
      defaults: ['all'],
      exemptTools: [],
      rules: [{ id: 'deploy', tool: 'bash', pattern: 'deploy', reason: 'deploys' }],
    },
    memory: { enabled: false, path: '/tmp/clarify.json', maxRecords: 5 },
    questions: { memoryHints: false, approvalContext: false, locale: 'zh' },
  })
  assert.equal(result.issues, undefined)
  assert.equal(result.value.enabled, false)
  assert.equal(result.value.prompt.prefix, 'Be brief.')
  assert.equal(result.value.gate.mode, 'ask')
  assert.deepEqual(result.value.gate.defaults, ['all'])
  assert.deepEqual(result.value.gate.rules, [{ id: 'deploy', tool: 'bash', pattern: 'deploy', reason: 'deploys' }])
  assert.equal(result.value.memory.maxRecords, 5)
})

test('validateConfig rejects unknown fields so a typo fails at load', () => {
  const top = validateConfig({ gateMode: 'ask' })
  assert.ok(top.issues)
  assert.match(top.issues[0].message, /unknown config field "gateMode"/)

  const nested = validateConfig({ gate: { modes: 'ask' } })
  assert.ok(nested.issues)
  assert.match(nested.issues[0].message, /unknown config field "modes"/)
})

test('validateConfig rejects invalid enums, regexes, and bounds', () => {
  assert.ok(validateConfig({ gate: { mode: 'sometimes' } }).issues)
  assert.ok(validateConfig({ gate: { defaults: ['everything'] } }).issues)
  assert.ok(validateConfig({ gate: { rules: [{ tool: 'bash', pattern: '(' }] } }).issues)
  assert.ok(validateConfig({ gate: { rules: [{ pattern: 'x' }] } }).issues)
  assert.ok(validateConfig({ memory: { maxRecords: 0 } }).issues)
  assert.ok(validateConfig({ memory: { maxRecords: 'many' } }).issues)
  assert.ok(validateConfig({ enabled: 'yes' }).issues)
})

test('published enums match the documented vocabulary', () => {
  assert.deepEqual(GATE_MODES, ['deny', 'ask', 'off'])
  assert.deepEqual(INTENT_MODES, ['execute', 'ask', 'object'])
  assert.deepEqual(GATE_CATEGORIES, ['delete', 'publish', 'destructive', 'privilege', 'all'])
})
