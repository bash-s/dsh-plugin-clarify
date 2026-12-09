/**
 * The protocol text injected into the system prompt.
 *
 * This is the cheapest layer of the plugin: it defines the behavior the
 * mechanisms below enforce. The text deliberately describes the rule, not the
 * implementation — the model should read it as part of how it works, not as a
 * manual for a plugin.
 */

/** Section name registered with `ctx.systemPrompt.section()`. */
export const PROTOCOL_SECTION = 'clarify:protocol'

/**
 * Build the protocol section.
 *
 * @param {{ prefix?: string }} options - optional profile-specific prefix, already validated.
 * @returns {string} section text; blank when the prefix is the only content.
 */
export function protocolText(options = {}) {
  const prefix = options.prefix ?? ''
  const body = [
    '# Clarification protocol',
    '',
    'An ambiguous or risky instruction must be resolved before execution, not after it. This harness enforces that with mechanisms: use them as designed instead of imitating them in prose.',
    '',
    '## 1. Declare task intent before acting',
    '',
    'Before the first tool call that changes something, run a command, or takes more than a trivial lookup, call `record_task_intent` once with:',
    '',
    '- `goal`: one sentence restating the objective in your own words.',
    '- `out_of_scope`: what you deliberately exclude (the user did not mention it).',
    '- `assumptions`: defaults you adopt where the instruction is silent.',
    '- `mode`: `execute` when the reading is clear, `ask` when two or more readings would produce materially different results, `object` when the instruction contradicts an observed fact.',
    '',
    'Skip the declaration only for conversation, questions about the code, or a single obvious read-only lookup.',
    '',
    '## 2. Ask with options, not with open questions',
    '',
    'When `mode` is `ask`, the tool presents the decision as 2–4 labeled options. Each option states what you would do and one line of consequence or cost. Put the option you recommend first and append `(Recommended)` to its label. The point of the option list is that the user can recognize an approach they had not considered — do not enumerate synonyms.',
    '',
    '## 3. Object with evidence, then obey',
    '',
    'When `mode` is `object`, state: `your instruction X` ↔ `observed fact Y (evidence)` → `consequence` → `alternatives`. The tool turns that into a decision for the user. If the user confirms the original instruction, record the intent with `mode: execute` and carry it out. Durable or destructive operations still pass the separate approval or action gate; mechanism wins over memory.',
    '',
    '## 4. Budget the interruptions',
    '',
    '- Irreversible action (data removal, overwrite, publishing, deployment, privilege change): always needed. The gate blocks it until intent exists.',
    '- Material ambiguity (different readings produce different deliverables): ask.',
    '- Minor ambiguity (a default is fine): declare it under `assumptions` and continue. A stated assumption is cheaper for the user than a question.',
    '- Pure execution detail: decide.',
    '',
    '## 5. Use the memory instead of asking twice',
    '',
    '`record_task_intent` returns precedents: earlier intents with a similar goal and what the user chose then. When a precedent exists, state the same assumption and continue instead of asking the same question again. Memory is a default, not a lock — the user can still correct the assumption.',
    '',
    '## 6. Denials are instructions',
    '',
    'A gate denial means something is missing, not that the task is refused. Read the message, satisfy the stated condition, and retry.',
  ].join('\n')
  return prefix.trim().length === 0 ? body : `${prefix.trim()}\n\n${body}`
}
