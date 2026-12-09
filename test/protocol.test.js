import assert from 'node:assert/strict'
import test from 'node:test'
import { PROTOCOL_SECTION, protocolText } from '../lib/protocol.js'

test('the protocol names the declaration tool and every enforcement rule', () => {
  const text = protocolText()
  assert.match(text, /record_task_intent/)
  assert.match(text, /out_of_scope/)
  assert.match(text, /assumptions/)
  assert.match(text, /\(Recommended\)/)
  assert.match(text, /precedent/i)
  assert.match(text, /approval/i)
})

test('the prefix is prepended and empty prefixes add nothing', () => {
  assert.equal(protocolText({ prefix: '' }), protocolText())
  assert.equal(protocolText({ prefix: '   ' }), protocolText())
  assert.ok(protocolText({ prefix: 'Team rule: be brief.' }).startsWith('Team rule: be brief.'))
})

test('the protocol contains no prompt-variable references', () => {
  assert.equal(protocolText().includes('{{'), false)
})

test('the section name is stable', () => {
  assert.equal(PROTOCOL_SECTION, 'clarify:protocol')
})
