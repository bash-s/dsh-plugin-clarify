# dsh-plugin-clarify

**Your agent explains what it understood before it acts.**

[![version](https://img.shields.io/badge/version-0.1.0-blue)](package.json)
[![license](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![dsh](https://img.shields.io/badge/dsh-0.2.x-8A2BE2)](https://github.com/deepseek-ai/deepseek-harness)
[![tests](https://img.shields.io/badge/tests-85%20passing-brightgreen)](test/)
[![dependencies](https://img.shields.io/badge/dependencies-0-success)](package.json)

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) plugin that turns a vague — or plainly wrong — instruction into a decision the human can actually make.

Instead of guessing silently, the agent restates the task, offers **2–4 labeled options with their costs**, objects with evidence when the instruction contradicts reality, and remembers which option you picked so the same ambiguity is never asked twice.

English | [中文](README.zh.md)

---

## The problem

> "Make it a bit better."
> "Optimize performance."
> "Clean up the repo."

These are not careless instructions. They are what a *human* can produce, because human knowledge is finite and incomplete: you often cannot name the thing you want until someone shows you the options.

Two structural reasons make this worse with language models:

1. **A model does not experience ambiguity.** "Optimize performance" feels specific enough to act on. The model has no reason to notice it means five different tasks to five people.
2. **The model is trained to keep going.** Stopping to ask reads as failing the task, so the default is to produce a plausible answer and hope it matches.

Prompting "ask when unsure" does not fix this. A rule that lives only in the prompt is a suggestion, and the failure mode is silent.

## The idea: the dialog is the knowledge

The fix is not "ask more questions". It is a different shape of question.

An open question — *"How do you want to optimize performance? Please describe."* — returns the cognitive load to the person who just told you they cannot resolve it.

A **decision table** does the opposite: it teaches.

```
You: 把这个弄好一点

Agent (before touching anything):

  I read this as:
  - Goal:      cut first-screen load from 3.2s to under 2s
  - Not doing: mobile layout (you didn't mention it)
  - Assuming:  the bottleneck is JS bundle size (Lighthouse evidence)

  ┌─ Which reading matches what you want? ──────────────────────────┐
  │ ○ A. Split the bundle         3 files, no new deps  (Recommended)│
  │ ○ B. Virtualize the list      smooth scrolling, +1 dependency    │
  │ ○ C. Cache the API            faster repeat visits, stale-data risk│
  │ ○ None of these — I'll describe it                               │
  └──────────────────────────────────────────────────────────────────┘
```

The option list is itself the knowledge. Seeing option **C** is what makes a user realise a cache was on the table. That is the "the agent opens a dialog to explain knowledge" behaviour, made concrete and cheap: not a lecture, but *your reading, externalized, with the roads not taken made visible*.

## What about wrong instructions?

Sometimes the instruction is based on a wrong fact. The plugin does not follow it silently, and it does not refuse either. It shows the conflict and returns the decision:

```
You: delete migrations/ — it's unused.

Agent:

  Your instruction:   delete migrations/ because it is unused.
  What I observed:    package.json runs migrations on deploy; the release notes
                      reference 2024_05_add_orders.sql
  Consequence:        rollback breaks; new environments cannot initialize
  Alternative:        move to archive/migrations/ and keep the deploy path

  ┌─ How should I proceed? ─────────────────────────────────────────┐
  │ ○ Use my alternative (Recommended)                               │
  │ ○ Continue as instructed anyway (accepting the consequence)      │
  │ ○ Stop — I will revise the instruction                           │
  └──────────────────────────────────────────────────────────────────┘
```

Three rules make this honest rather than annoying:

- **Evidence or silence.** An objection must name what was observed, not "I think this is a bad idea".
- **The human still decides.** If you choose "continue anyway", it runs — and irreversible operations still pass the separate safety gate.
- **Mechanism over memory.** A past "yes" never silently authorises a destructive action later.

## Design principles

1. **Never guess silently.** A plausible guess and a correct answer look the same to the model; only the human can tell them apart.
2. **Options over questions.** A question returns the burden; a short list of labeled options returns *knowledge*. The user learns what was possible while choosing.
3. **Evidence before objection.** The agent may disagree with an instruction, but only by showing what it observed and what would follow.
4. **Budget the interruptions.** Irreversible actions always ask; material ambiguity asks; minor ambiguity becomes a stated assumption and proceeds.
5. **Mechanism over discipline.** Anything that must not depend on the model remembering is enforced by the harness, not requested in prose.

## Features

| | |
|---|---|
| 🧾 **Declared intent** | `record_task_intent` records `goal`, `out_of_scope`, `assumptions`, `mode` — a reading the human can check at a glance. |
| 🗂️ **Option questions** | `mode: "ask"` renders the reading as 2–4 labeled choices (plus "none of these") in the normal DSH question card. |
| ⚖️ **Evidence objections** | `mode: "object"` presents conflict → evidence → consequence → alternatives, and lets the human decide. |
| 🛑 **Irreversible-action gate** | A matching `delete` / `publish` / `destructive` / `privilege` call is refused — or held for approval — until this instruction has a declared intent. |
| 🧠 **Clarification memory** | Declarations and answered questions persist across sessions, so a resolved ambiguity becomes a stated assumption. |
| 🌐 **Localized copy** | Generated questions, denials, and approval reasons are available in English or Chinese (`questions.locale`). |
| 📦 **Zero dependencies** | Plain ESM; only public Host services and Node built-ins. No build step. |

## Install

### Requirements

- DeepSeek Harness **0.2.x** (developed and tested against `0.2.2-rc.5`)
- Node **≥ 20**
- No runtime dependencies

### From Plugin Manager

1. Open **Plugins** → **Add plugin** → **Local directory**, and pick this folder.
2. Enable **Clarify gate**.

### From a Git repository

```text
plugin_manager action=install_bundle target=github:<owner>/<repo>
```

Keep `package.json` at the repository root — DSH reads `dsh.bundle.patch` from there.

### After installing

**Restart DSH, then open a new session.** The tool and the gate are attached when an agent is created; a config reload re-attaches them to live agents, but a changed plugin file needs the next DSH start. Already-running agents are adopted automatically, so your current session keeps working.

### Verify it works

- **Plugins** lists **Clarify gate** with its icon.
- A new session's system prompt contains `# Clarification protocol`.
- The tool `record_task_intent` appears in the session's tool list.
- Try a destructive-looking command without declaring intent: it should be refused with a message telling you what to do next.

## Usage

### The normal loop

```mermaid
flowchart LR
  A["vague instruction"] --> B["record_task_intent<br/>read the task back"]
  B -->|"mode: execute"| C{"irreversible<br/>tool call?"}
  B -->|"mode: ask"| D["question card<br/>2–4 options"]
  B -->|"mode: object"| E["conflict card<br/>evidence + options"]
  D --> B2["re-declare with<br/>the chosen option"]
  E --> B2
  B2 --> C
  C -->|"intent declared"| F["execute"]
  C -->|"no intent"| G["gate refuses once<br/>with instructions"]
  G --> B
```

### Declaring intent

```jsonc
// mode: "execute" — the reading is clear
{
  "goal": "archive migrations/ instead of deleting it",
  "out_of_scope": ["release history", "deploy scripts"],
  "assumptions": ["tests stay where they are"],
  "mode": "execute"
}
```

The tool answers with the declaration it stored, plus any precedents from earlier sessions:

```text
[active] Task intent: archive migrations/ instead of deleting it
Excluded: release history; deploy scripts
Assumed: tests stay where they are
Precedents from earlier sessions (defaults, not locks):
- trim the repository by archiving migrations | mode=execute | decided: archive
```

### Reading someone's mind, cheaply

The `ask` and `object` modes produce the cards shown above. The card is a normal DSH user question, so it works in the Web UI, Desktop, ACP, and headless profiles alike; no custom frontend is shipped.

### When the gate fires

A refusal is a tool result, not a failed turn:

```text
被澄清闸门拦截：「pwsh」会删除文件、目录或其内容，而本条指令还没有声明任务意图。
被拦截的调用： Remove-Item -Path build -Recurse -Force

先声明你的理解，再重试同一调用：
- 调用 `record_task_intent`，填写 `goal`、`out_of_scope`、`assumptions`、`mode`；…
```

Read it as "one step is missing", declare, retry — the same call then passes.

## Configuration

All fields are optional and defaulted. Edit the row in your profile's `cordis.patch.yml`:

```yaml
# ~/.dsh/profiles/<profile>/cordis.patch.yml
- id: clarify
  name: dsh-plugin-clarify
  config:
    enabled: true
    prompt:
      enabled: true          # register the protocol section
      prefix: ''             # your own house rules, prepended
    gate:
      mode: deny             # deny | ask | off
      defaults: [delete, publish, destructive]   # + privilege, all
      rules: []              # extra { tool, pattern, reason } rules
      exemptTools: [record_task_intent, ask_user_question]
    memory:
      enabled: true
      path: ''               # '' → <DSH_HOME>/plugin-data/dsh-plugin-clarify/memory.json
      maxRecords: 200
    questions:
      memoryHints: true      # "last time you chose X" on similar questions
      approvalContext: true  # declared intent inside gated approvals
      locale: en             # en | zh
```

| Key | Default | Description |
|---|---|---|
| `enabled` | `true` | Master switch. `false` keeps the plugin installed but inert. |
| `prompt.enabled` | `true` | Register the clarification protocol in the system prompt. |
| `prompt.prefix` | `''` | Extra instructions prepended to the default protocol. |
| `gate.mode` | `deny` | `deny` refuses once with instructions; `ask` holds the call for one approval; `off` disables the gate. |
| `gate.defaults` | `[delete, publish, destructive]` | Built-in rule categories. `all` adds the opt-in `privilege`. |
| `gate.rules` | `[]` | Custom rules: `{ id?, tool, pattern?, reason }`; `pattern` is a regex over the call's string arguments. |
| `gate.exemptTools` | `[record_task_intent, ask_user_question]` | Tools that are never gated. |
| `memory.enabled` | `true` | Persist declarations and answered questions across sessions. |
| `memory.path` | `''` | Override the memory file location. |
| `memory.maxRecords` | `200` | Per-list capacity; oldest records are dropped first. |
| `questions.memoryHints` | `true` | Add precedent notes to similar questions. |
| `questions.approvalContext` | `true` | Put the declared intent and matched rule in gated approval prompts. |
| `questions.locale` | `en` | Language of generated questions, denials, approval reasons, and rule consequences: `en` or `zh`. |

Unknown keys fail at load on purpose — a typo in a safety setting should not silently keep the default.

> **Note on the config form:** because the plugin has no dependencies, its schema is a hand-written Standard Schema rather than a native Schemastery graph. Plugin Manager therefore shows this row as `unsupported` and offers no form; configuration is edited in `cordis.patch.yml`.

### Built-in irreversible rules

| Category | Matches |
|---|---|
| `delete` | `rm` / `rmdir` / `unlink` / `shred` at a command position, PowerShell `Remove-Item` / `Clear-Content` / `ri` / `del` / `rd`, `delete_file`, `git clean` |
| `publish` | `npm` / `pnpm` / `yarn publish`, `twine upload`, `cargo publish`, `gem push`, `gh release create`, `vercel --prod`, `fly deploy`, `wrangler deploy`, `netlify deploy` |
| `destructive` | `DROP` / `TRUNCATE` on tables, databases, schemas; `mkfs`; `dd of=/dev/…`; `git push --force`; `Format-Volume`; recursive `Remove-Item` |
| `privilege` *(opt-in)* | `sudo`, `Start-Process -Verb RunAs`, `Set-ExecutionPolicy` |

Patterns match human-readable argument strings, so `cd build; rm -rf dist` is caught while `echo "rm -rf"` is not.

```yaml
# add a project-specific rule
gate:
  rules:
    - id: migrate-down
      tool: pwsh
      pattern: '\bmigrate\s+down\b'
      reason: 'rolls the production database back'
```

## How it works

```mermaid
flowchart TB
  subgraph prompt["Layer 1 — prompt"]
    P["system prompt section<br/>the clarification protocol"]
  end
  subgraph mechanism["Layer 2 — mechanism"]
    T["record_task_intent"]
    G["tools/pre-execute gate"]
    Q["user-questions/request"]
    A["approval/request"]
  end
  subgraph memory["Layer 3 — memory"]
    M["memory.json<br/>intents + answered questions"]
  end
  P --> T
  T <--> M
  Q --> T
  G --> T
  A <--> T
```

- **Prompt** states the protocol. Cheap, but only a suggestion.
- **Mechanism** enforces it. The gate lives in `tools/pre-execute`, so it holds even when the model forgets to ask; the declaration and the question are one tool call, so the reading cannot drift from what was shown.
- **Memory** is a derived cache. The declaration is a logged tool result and the decisions are logged question answers — everything the model sees is reconstructible from the session log. The file only carries what one session cannot see: how *other* sessions resolved a similar ambiguity. Corrupt or missing, it degrades to "ask again"; it never breaks a session.

Project layout:

```text
dsh-plugin-clarify/
├── index.js              # plugin entry: layers, registrations, lifecycle
├── lib/
│   ├── protocol.js       # system-prompt section
│   ├── gate.js           # rules, matching, denial/approval copy (en/zh)
│   ├── state.js          # per-agent active/stale declaration
│   ├── questions.js      # question enrichment + answer→memory pairing
│   ├── memory.js         # bounded, atomically written JSON store
│   ├── text.js           # tokenizer, similarity, argument flattening
│   └── config.js         # Standard Schema config with defaults
├── tools/record-intent.js
├── locale/               # Plugin Manager display metadata (en, zh)
├── docs/                 # detail document + feature illustration
└── test/                 # 85 tests, node:test only
```

## Development

```bash
node --check index.js   # syntax
node --test             # 85 tests, no framework required
```

The suite covers config validation, rule matching (including false-positive cases such as `echo "rm -rf"`), similarity and Chinese tokenization, memory capacity and corruption recovery, declaration staleness, question enrichment/pairing, and the plugin's own wiring against a fake Host that reproduces the live `agent/created` payload and event shapes.

## FAQ

**Does this make the agent interrupt me constantly?**
No. The gate only touches irreversible calls; read-only work and ordinary edits proceed. Declarations are once per instruction, and a near-identical retry of an already-allowed call is exempt. Memory removes repeat questions over time.

**What if I pick the "wrong" option?**
The card is a decision surface, not a test. Any choice is recorded with the declaration, and the next similar task starts from that precedent — as a stated assumption you can correct, not as a lock.

**What if the user is the one who is wrong?**
That is exactly what `mode: "object"` is for: evidence, consequence, alternatives, decision back to the human. If you insist, it obeys — but irreversible actions still pass the safety gate.

**Does it stop the agent from acting at all?**
No. The default mode is `deny`, which refuses a gated call *once* and tells the model exactly how to proceed. The instruction is never silently dropped.

**Where is the memory, and how do I clear it?**
`<DSH_HOME>/plugin-data/dsh-plugin-clarify/memory.json`. Delete it to start fresh; set `memory.enabled: false` to disable persistence entirely.

**Can child agents ask the user?**
No — DSH rejects delegated callers. The tool records the declaration and tells the child to report the open decision in its final answer.

## Limitations

- **Existing agents need a restart to pick up a replaced plugin file.** Config reloads re-attach the gate, but new code loads on the next DSH start.
- **The gate matches arguments, not intent.** An obfuscated or unusual command can slip through. Add rules for your own tools, or use `gate.mode: "ask"`.
- **Similarity is lexical, not semantic.** Token overlap (words, CJK bigrams) can miss a paraphrase. That weakens a hint, never the gate.
- **`gate.mode: "ask"` depends on an approval answerer.** With approvals unavailable it fails closed. This path was not covered by the live test run (approvals are auto-rejected in that session); it is covered by unit tests.
- **The memory is process-local for reads.** It is loaded at plugin start and written on each record; another process editing the same file is last-write-wins.

## License

[MIT](LICENSE)

---

Built for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). Issues and pull requests are welcome; please include the session log excerpt that shows the behaviour you hit.
