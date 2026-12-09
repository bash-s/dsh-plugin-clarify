import assert from 'node:assert/strict'
import test from 'node:test'
import {
  approvalReason,
  compileRules,
  denialMessage,
  describeCall,
  isExempt,
  matchGate,
  ruleMatches,
} from '../lib/gate.js'

const defaults = { defaults: ['delete', 'publish', 'destructive'], rules: [] }

test('compileRules expands categories in a stable order', () => {
  const rules = compileRules(defaults)
  assert.ok(rules.some((rule) => rule.id === 'shell-remove'))
  assert.ok(rules.some((rule) => rule.id === 'shell-publish'))
  assert.ok(!rules.some((rule) => rule.id === 'shell-privilege'))
  assert.ok(rules.every((rule) => typeof rule.category === 'string'))
  // Categories appear in one contiguous block so display order is predictable.
  const sequence = rules.map((rule) => rule.category)
  const block = [...new Set(sequence)]
  assert.deepEqual(sequence, sequence.slice().sort((left, right) => block.indexOf(left) - block.indexOf(right)))
})

test('compileRules expands "all" and appends custom rules', () => {
  const rules = compileRules({
    defaults: ['all'],
    rules: [{ id: 'custom', tool: 'deploy_cli', reason: 'deploys' }],
  })
  assert.ok(rules.some((rule) => rule.id === 'shell-privilege'))
  assert.deepEqual(rules.at(-1), { id: 'custom', tool: 'deploy_cli', reason: 'deploys', category: 'custom' })
})

test('matchGate needs the tool name and, when present, the pattern', () => {
  const rules = compileRules(defaults)
  const hit = matchGate(rules, { name: 'bash', arguments: { command: 'rm -rf dist' } })
  assert.equal(hit?.id, 'shell-remove')
  assert.equal(matchGate(rules, { name: 'bash', arguments: { command: 'ls -la' } }), undefined)
  assert.equal(matchGate(rules, { name: 'read', arguments: { file_path: 'rm -rf dist' } }), undefined)
})

test('rm inside quoted harmless text is not a delete command', () => {
  const rules = compileRules(defaults)
  assert.equal(matchGate(rules, { name: 'bash', arguments: { command: 'echo "please rm -rf later"' } }), undefined)
  assert.ok(matchGate(rules, { name: 'bash', arguments: { command: 'cd build; rm -rf dist' } }))
})

test('pwsh Remove-Item is matched only at a command position', () => {
  const rules = compileRules(defaults)
  assert.ok(matchGate(rules, { name: 'pwsh', arguments: { command: 'Remove-Item -Recurse build' } }))
  assert.ok(matchGate(rules, { name: 'pwsh', arguments: { command: 'Get-ChildItem; Remove-Item a.txt' } }))
  assert.equal(matchGate(rules, { name: 'pwsh', arguments: { command: 'Write-Output "Remove-Item a.txt"' } }), undefined)
})

test('privilege category is opt-in', () => {
  assert.equal(matchGate(compileRules(defaults), { name: 'bash', arguments: { command: 'sudo apt install x' } }), undefined)
  const rules = compileRules({ defaults: ['privilege'], rules: [] })
  assert.equal(matchGate(rules, { name: 'bash', arguments: { command: 'sudo apt install x' } })?.id, 'shell-privilege')
})

test('a custom regex that fails to compile never matches', () => {
  assert.equal(ruleMatches({ tool: 'bash', pattern: '(', reason: 'x' }, { name: 'bash', arguments: 'x' }), false)
})

test('isExempt only matches exact tool names', () => {
  assert.equal(isExempt(['a', 'b'], 'a'), true)
  assert.equal(isExempt(['a'], 'a2'), false)
})

test('describeCall prefers the command field over other string arguments', () => {
  assert.equal(
    describeCall({ name: 'pwsh', arguments: { command: 'Remove-Item -Recurse build', description: 'Attempt delete' } }),
    'Remove-Item -Recurse build',
  )
  assert.equal(
    describeCall({ name: 'bash', arguments: { command: 'rm -rf dist', timeoutMs: 5 } }),
    'rm -rf dist',
  )
  assert.match(describeCall({ name: 'delete_file', arguments: { path: 'a.txt' } }), /a\.txt/)
})

test('denialMessage follows the configured locale', () => {
  const input = {
    rule: { id: 'pwsh-remove', reason: 'removes files, directories, or their contents' },
    call: { name: 'pwsh', arguments: { command: 'Remove-Item -Recurse build' } },
    stale: undefined,
    locale: 'zh',
  }
  const text = denialMessage(input)
  assert.match(text, /被澄清闸门拦截/)
  assert.match(text, /会删除文件、目录或其内容/)
  assert.match(text, /record_task_intent/)
  assert.equal(denialMessage({ ...input, locale: 'en' }).includes('Blocked by the clarify gate'), true)
})

test('denialMessage names the tool, the rule, and the next step', () => {
  const text = denialMessage({
    rule: { reason: 'removes files or directories' },
    call: { name: 'bash', arguments: { command: 'rm -rf dist' } },
    stale: undefined,
  })
  assert.match(text, /Blocked by the clarify gate/)
  assert.match(text, /record_task_intent/)
  assert.match(text, /mode: "ask"/)
})

test('denialMessage includes the stale declaration when one exists', () => {
  const text = denialMessage({
    rule: { reason: 'removes files or directories' },
    call: { name: 'bash', arguments: { command: 'rm -rf dist' } },
    stale: { goal: 'trim the repo', outOfScope: ['docs'], assumptions: ['tests stay'] },
  })
  assert.match(text, /Previous declaration/)
  assert.match(text, /excluded: docs/)
  assert.match(text, /assumed: tests stay/)
})

test('approvalReason explains the action for a human', () => {
  const text = approvalReason({
    rule: { reason: 'removes files or directories' },
    call: { name: 'bash', arguments: { command: 'rm -rf dist' } },
    intent: { goal: 'trim the repo', outOfScope: ['docs'], assumptions: ['tests stay'] },
  })
  assert.match(text, /removes files or directories/)
  assert.match(text, /Declared goal: trim the repo/)
})
