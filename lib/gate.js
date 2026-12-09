/**
 * Structural gate over irreversible tool calls.
 *
 * A harness cannot rely on the model choosing to declare what it understood.
 * `tools/pre-execute` receives every pending call and can deny it, so the rule
 * becomes mechanical: a call that matches an irreversible rule is refused until
 * the current instruction has a declared task intent. The denial is not a
 * failure of the task — it is the gate telling the model which step is missing.
 */

import { argumentsText } from './text.js'

/**
 * Built-in rules, grouped by category.
 *
 * Order inside a category matters only for display; matching stops at the first
 * hit. Patterns run against the JSON-decoded string values of the call
 * arguments, so both `rm -rf build` and `{"command":"rm -rf build"}` match.
 */
export const BUILTIN_RULES = {
  delete: [
    {
      id: 'shell-remove',
      tool: 'bash',
      pattern: String.raw`(^|[;&|]\s*)(sudo\s+)?(rm|rmdir|unlink|shred)\s`,
      reason: 'removes files or directories',
    },
    {
      id: 'pwsh-remove',
      tool: 'pwsh',
      pattern: String.raw`(^|[\n;|&]\s*)(Remove-Item|Clear-Content|Remove-ItemProperty|ri|del|erase|rd|rmdir|rm)\b`,
      reason: 'removes files, directories, or their contents',
    },
    {
      id: 'fs-delete',
      tool: 'delete_file',
      reason: 'deletes a file',
    },
    {
      id: 'shell-git-clean',
      tool: 'bash',
      pattern: String.raw`\bgit\s+clean\b`,
      reason: 'discards untracked files',
    },
  ],
  publish: [
    {
      id: 'shell-publish',
      tool: 'bash',
      pattern: String.raw`\b(npm\s+publish|pnpm\s+publish|yarn\s+npm\s+publish|twine\s+upload|cargo\s+publish|gem\s+push|gh\s+release\s+create)\b`,
      reason: 'publishes a package or release to the outside world',
    },
    {
      id: 'pwsh-publish',
      tool: 'pwsh',
      pattern: String.raw`\b(npm\s+publish|pnpm\s+publish|yarn\s+npm\s+publish|dotnet\s+nuget\s+push|gh\s+release\s+create)\b`,
      reason: 'publishes a package or release to the outside world',
    },
    {
      id: 'deploy-cli',
      tool: 'bash',
      pattern: String.raw`(\bvercel\s+--prod\b|\bfly\s+deploy\b|\bwrangler\s+deploy\b|\bnetlify\s+deploy\b)`,
      reason: 'deploys to a live environment',
    },
    {
      id: 'deploy-pwsh',
      tool: 'pwsh',
      pattern: String.raw`(\bvercel\s+--prod\b|\bfly\s+deploy\b|\bwrangler\s+deploy\b|\bnetlify\s+deploy\b)`,
      reason: 'deploys to a live environment',
    },
  ],
  destructive: [
    {
      id: 'sql-destructive',
      tool: 'bash',
      pattern: String.raw`\b(DROP|TRUNCATE)\s+(TABLE|DATABASE|SCHEMA)\b`,
      reason: 'drops or truncates database objects',
    },
    {
      id: 'sql-destructive-pwsh',
      tool: 'pwsh',
      pattern: String.raw`\b(DROP|TRUNCATE)\s+(TABLE|DATABASE|SCHEMA)\b`,
      reason: 'drops or truncates database objects',
    },
    {
      id: 'shell-destructive',
      tool: 'bash',
      pattern: String.raw`(\bmkfs(\.\w+)?\s|\bdd\s+.*\bof=/dev/|\bgit\s+push\s+.*(?:--force|-f)\b)`,
      reason: 'formats a device or rewrites remote history',
    },
    {
      id: 'pwsh-destructive',
      tool: 'pwsh',
      pattern: String.raw`(\bFormat-Volume\b|\bgit\s+push\s+.*(?:--force|-f)\b|\bRemove-Item\b.*\b-Recurse\b)`,
      reason: 'formats a volume, rewrites remote history, or deletes a tree',
    },
  ],
  privilege: [
    {
      id: 'shell-privilege',
      tool: 'bash',
      pattern: String.raw`^\s*sudo\s`,
      reason: 'runs with elevated privileges',
    },
    {
      id: 'pwsh-privilege',
      tool: 'pwsh',
      pattern: String.raw`\b(Start-Process\b.*\b-Verb\s+RunAs\b|\bSet-ExecutionPolicy\b)`,
      reason: 'elevates privileges or changes execution policy',
    },
  ],
}

const ALL_CATEGORIES = Object.keys(BUILTIN_RULES)

/**
 * Resolve configured categories and custom rules into a flat rule list.
 *
 * @param {{ defaults: string[], rules: object[] }} gate - resolved gate config.
 * @returns {Array<{ id: string, tool: string, pattern?: string, reason: string }>} compiled rules.
 */
export function compileRules(gate) {
  const selected = new Set()
  for (const category of gate.defaults) {
    if (category === 'all') {
      for (const name of ALL_CATEGORIES) selected.add(name)
    } else if (Object.hasOwn(BUILTIN_RULES, category)) {
      selected.add(category)
    }
  }
  const rules = []
  for (const category of ALL_CATEGORIES) {
    if (!selected.has(category)) continue
    for (const rule of BUILTIN_RULES[category]) rules.push({ ...rule, category })
  }
  gate.rules.forEach((rule, index) => {
    rules.push({
      id: rule.id ?? `custom-${index + 1}`,
      tool: rule.tool,
      ...rule.pattern === undefined ? {} : { pattern: rule.pattern },
      reason: rule.reason ?? 'is configured as irreversible',
      category: 'custom',
    })
  })
  return rules
}

/**
 * Match one pending tool call against the compiled rules.
 *
 * @param {{ id: string, tool: string, pattern?: string, reason?: string, category?: string }} rule - one compiled rule.
 * @param {{ name: string, arguments: unknown }} call - pending tool call.
 * @returns {boolean} whether the rule matches this call.
 */
export function ruleMatches(rule, call) {
  if (rule.tool !== call.name) return false
  if (rule.pattern === undefined) return true
  let expression
  try {
    expression = new RegExp(rule.pattern)
  } catch {
    return false
  }
  const text = `${argumentsText(call.arguments)}\n${safeJson(call.arguments)}`
  return expression.test(text)
}

function safeJson(value) {
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    return ''
  }
}

/**
 * Find the first rule matching a call.
 *
 * @param {Array<object>} rules - compiled rules.
 * @param {{ name: string, arguments: unknown }} call - pending tool call.
 * @returns {object | undefined} the matching rule.
 */
export function matchGate(rules, call) {
  return rules.find((rule) => ruleMatches(rule, call))
}

/**
 * Whether a tool is exempt from the gate regardless of its arguments.
 *
 * @param {readonly string[]} exemptTools - configured exemptions.
 * @param {string} name - tool name.
 * @returns {boolean} whether the tool is exempt.
 */
export function isExempt(exemptTools, name) {
  return exemptTools.includes(name)
}

/** A compact one-line description of the refused call, bounded for a denial message. */
export function describeCall(call, max = 240) {
  const args = call.arguments
  const command = typeof args === 'object' && args !== null && typeof args.command === 'string'
    ? args.command
    : undefined
  const raw = command ?? (call.name === 'bash' || call.name === 'pwsh'
    ? argumentsText(args)
    : safeJson(args))
  const text = raw.replace(/\s+/g, ' ').trim()
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

/** Chinese copy for the built-in rules' consequences. */
const RULE_REASON_ZH = {
  'shell-remove': '会删除文件或目录',
  'pwsh-remove': '会删除文件、目录或其内容',
  'fs-delete': '会删除文件',
  'shell-git-clean': '会丢弃未跟踪的文件',
  'shell-publish': '会把包或发布物推到外部',
  'pwsh-publish': '会把包或发布物推到外部',
  'deploy-cli': '会部署到线上环境',
  'deploy-pwsh': '会部署到线上环境',
  'sql-destructive': '会删除或清空数据库对象',
  'sql-destructive-pwsh': '会删除或清空数据库对象',
  'shell-destructive': '会格式化设备或改写远端历史',
  'pwsh-destructive': '会格式化卷、改写远端历史或删除整棵目录树',
  'shell-privilege': '会以提权方式运行',
  'pwsh-privilege': '会提权或修改执行策略',
}

/** The rule's consequence in the requested locale, falling back to its declared reason. */
function ruleReason(rule, locale) {
  return locale === 'zh' ? (RULE_REASON_ZH[rule.id] ?? rule.reason) : rule.reason
}

/** Locale-specific copy for gate messages. */
const GATE_TEXT = {
  en: {
    blocked: (name, reason) => `Blocked by the clarify gate: "${name}" ${reason}, and this instruction has no declared task intent yet.`,
    refused: 'Refused call:',
    next: 'Declare what you understood, then retry the same call:',
    declare: '- call `record_task_intent` with `goal`, `out_of_scope`, `assumptions`, and `mode`; it returns precedents from earlier sessions and opens the gate for this instruction.',
    ask: '- if the intent is unclear, use `mode: "ask"`; the tool presents labeled options to the user.',
    object: '- if the instruction contradicts what you observed, use `mode: "object"` with the conflicting evidence.',
    previous: 'Previous declaration for an earlier instruction (now stale):',
    excluded: '- excluded:',
    assumed: '- assumed:',
    redeclare: 'Re-declare it if it still describes this instruction.',
    operation: (reason) => `this operation ${reason}.`,
    declared: 'Declared goal:',
    noIntent: 'No task intent was declared for this instruction.',
  },
  zh: {
    blocked: (name, reason) => `被澄清闸门拦截：「${name}」${reason}，而本条指令还没有声明任务意图。`,
    refused: '被拦截的调用：',
    next: '先声明你的理解，再重试同一调用：',
    declare: '- 调用 `record_task_intent`，填写 `goal`、`out_of_scope`、`assumptions`、`mode`；它会返回历史先例，并为这条指令打开闸门。',
    ask: '- 如果意图不明确，用 `mode: "ask"`，工具会把带标签的选项呈现给用户。',
    object: '- 如果指令与你观察到的事实冲突，用 `mode: "object"` 并附上冲突证据。',
    previous: '更早指令的声明（现已失效）：',
    excluded: '- 不包含：',
    assumed: '- 假设：',
    redeclare: '如果它仍然描述当前指令，请重新声明。',
    operation: (reason) => `此操作${reason}。`,
    declared: '已声明的目标：',
    noIntent: '本条指令尚未声明任务意图。',
  },
}

/** Resolve one locale's gate copy, falling back to English. */
function gateText(locale) {
  return GATE_TEXT[locale] ?? GATE_TEXT.en
}

/**
 * The denial text returned to the model when a gated call runs without intent.
 *
 * @param {{ rule: object, call: object, stale: object | undefined, locale?: string }} input - matching rule, refused call, a stale intent when one exists, and copy locale.
 * @returns {string} model-facing denial.
 */
export function denialMessage(input) {
  const { rule, call, stale } = input
  const t = gateText(input.locale)
  const lines = [
    `${t.blocked(call.name, ruleReason(rule, input.locale))}`,
    `${t.refused} ${describeCall(call)}`,
    '',
    t.next,
    t.declare,
    t.ask,
    t.object,
  ]
  if (stale !== undefined) {
    lines.push('', `${t.previous} ${stale.goal}`)
    if (stale.outOfScope.length > 0) lines.push(`${t.excluded} ${stale.outOfScope.join('; ')}`)
    if (stale.assumptions.length > 0) lines.push(`${t.assumed} ${stale.assumptions.join('; ')}`)
    lines.push(t.redeclare)
  }
  return lines.join('\n')
}

/**
 * Human-facing reason attached when the gate uses the approval channel instead
 * of a denial, so the approval card explains the operation rather than only
 * asking "allow?".
 */
export function approvalReason(input) {
  const { rule, call, intent } = input
  const t = gateText(input.locale)
  const lines = [
    `clarify gate: ${t.operation(ruleReason(rule, input.locale))}`,
    `${t.refused} ${describeCall(call)}`,
  ]
  if (intent !== undefined) {
    lines.push(`${t.declared} ${intent.goal}`)
    if (intent.outOfScope.length > 0) lines.push(`${t.excluded} ${intent.outOfScope.join('; ')}`)
    if (intent.assumptions.length > 0) lines.push(`${t.assumed} ${intent.assumptions.join('; ')}`)
  } else {
    lines.push(t.noIntent)
  }
  return lines.join('\n')
}
