# dsh-plugin-clarify

**让 Agent 在动手之前，先把它理解的任务讲清楚。**

[![version](https://img.shields.io/badge/version-0.1.0-blue)](package.json)
[![license](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![dsh](https://img.shields.io/badge/dsh-0.2.x-8A2BE2)](https://github.com/deepseek-ai/deepseek-harness)
[![tests](https://img.shields.io/badge/tests-85%20passing-brightgreen)](test/)
[![dependencies](https://img.shields.io/badge/dependencies-0-success)](package.json)

一个面向 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的**澄清闸门**插件：把模糊、甚至错误的指令，变成一个人类真正能做的决定。

Agent 不再默默猜：它先复述任务、给出 **2–4 个带代价的选项**、发现指令与事实冲突时用证据提出异议，并记住你选过的方案——同一个问题不会问第二次。

[English](README.md) | 中文

---

## 问题不在模型，在信息

> “把这个弄好一点。”
> “优化一下性能。”
> “清理一下仓库。”

这不是用户偷懒。**人的知识本来就是有限、不全面的**：很多时候，你不看到选项就不知道自己想要什么。

而语言模型让这件事更糟，有两个结构性的原因：

1. **模型感受不到模糊。** “优化性能”在它看来足够具体、可以动手；它没有理由意识到，这在五个人眼里是五件不同的事。
2. **模型被训练成继续干活。** 停下来提问看起来像没完成任务，所以默认行为是给一个看起来合理的答案，赌它是对的。

只在提示词里写“不确定就请问”并不能解决——那只是建议，失败时还是悄无声息。

## 核心想法：对话框本身就是知识传递

关键不是“多问”，而是**换一种问法**。

开放式提问——*“你想怎么优化性能？请详细说明。”*——等于把认知负担原样退回给刚刚说“我不知道”的人。

**选项式提问**恰好相反：它在教。

```
你：把这个弄好一点

Agent（还没动任何工具）：

  我对任务的理解：
  - 目标：首屏时间从 3.2s 降到 2s 以内
  - 不包括：移动端适配（你没提，默认排除）
  - 假设：瓶颈在 JS 包体积（依据：Lighthouse 报告）

  ┌─ 下面哪个理解符合你的意图？─────────────────────────────────────┐
  │ ○ A. 拆分 JS 包       改 3 个文件，不引入新依赖（Recommended）  │
  │ ○ B. 列表虚拟滚动     滚动更顺，需引入虚拟化依赖                 │
  │ ○ C. 加接口缓存       重复访问更快，有一致性风险                 │
  │ ○ 都不是 —— 我来描述                                           │
  └────────────────────────────────────────────────────────────────┘
```

**选项本身就是知识。** 用户看到 C 才意识到“原来还能加缓存”——这就是“Agent 弹对话框为人类解释知识”的具体形态：不是讲课，而是把 Agent 的理解外化，把没被选中的路也摆出来。

## 指令本身就是错的，怎么办？

有些指令建立在错误的事实上。插件不照着做，也不擅自拒绝，而是把冲突摆出来，把决定权还回去：

```
你：删掉 migrations/，它没用了。

Agent：

  你的指令        删除 migrations/，理由是不再使用
  我观察到的事实  package.json 的部署脚本会执行迁移；发布说明引用了
                  2024_05_add_orders.sql
  后果            已有环境无法回滚，新环境无法初始化数据库
  替代方案        移到 archive/migrations/，保留部署路径

  ┌─ 要如何继续？──────────────────────────────────────────────────┐
  │ ○ 采用替代方案（Recommended）                                   │
  │ ○ 仍按原指令继续（并接受上述后果）                               │
  │ ○ 停止 —— 我来修改指令                                         │
  └────────────────────────────────────────────────────────────────┘
```

三条规则让它诚实而不烦人：

- **有证据才有异议权。** 异议必须说明“观察到了什么”，而不是“我觉得不好”。
- **决定权仍在人类。** 你选“仍按原指令继续”，它就执行；但不可逆操作仍要过独立的安全闸门。
- **机制优先于记忆。** 过去某个“同意”不会悄悄授权未来的破坏性操作。

## 设计原则

1. **绝不默默猜。** 在模型眼里，合理的猜测和正确答案长得一模一样；只有人类能分辨。
2. **给选项，而不是抛问题。** 提问只是把负担退回去；几个带标签的选项是在**传递知识**——用户一边选，一边知道原来还有这些可能。
3. **先有证据，再有异议。** Agent 可以不同意指令，但必须说明观察到了什么、会导致什么后果。
4. **给打断定预算。** 不可逆操作必须问；关键歧义要问；次要歧义写成显式假设后继续。
5. **机制优先于自觉。** 不能依赖模型记住的事情，交给 harness 强制，而不是写在提示词里请求。

## 能力

| | |
|---|---|
| 🧾 **任务意图声明** | `record_task_intent` 记录 `goal`、`out_of_scope`、`assumptions`、`mode`——一眼能看懂的理解。 |
| 🗂️ **选项式提问** | `mode: "ask"` 把理解渲染成 2–4 个带标签选项（外加“都不是”），走 DSH 原生问题卡。 |
| ⚖️ **带证据异议** | `mode: "object"` 呈现 冲突 → 证据 → 后果 → 替代方案，由人类决定。 |
| 🛑 **不可逆操作闸门** | 命中 `delete` / `publish` / `destructive` / `privilege` 的调用，在本条指令声明前被拒绝或挂起审批。 |
| 🧠 **澄清记忆** | 声明与已回答的问题跨会话保存，解决过的歧义变成下一次的“显式假设”。 |
| 🌐 **文案本地化** | 生成的问题、拒绝、审批原因支持英文或中文（`questions.locale`）。 |
| 📦 **零运行时依赖** | 纯 ESM，只用 Host 公开服务和 Node 内置模块，无构建步骤。 |

## 安装

### 要求

- DeepSeek Harness **0.2.x**（开发与实测基于 `0.2.2-rc.5`）
- Node **≥ 20**
- 无运行时依赖

### 通过 Plugin Manager

1. 打开 **Plugins（插件）** → **Add plugin** → **Local directory**，选中本目录。
2. 启用 **澄清闸门（Clarify gate）**。

### 从 Git 仓库

```text
plugin_manager action=install_bundle target=github:<owner>/<repo>
```

`package.json` 必须位于仓库根目录——DSH 从那里读取 `dsh.bundle.patch`。

### 安装之后

**重启 DSH，然后新建会话。** 工具和闸门在 Agent 创建时挂载；配置重载会重新接管存活 Agent，但替换过的插件文件要等下一次启动才加载。已在运行的 Agent 会被自动接管，所以当前会话不会“掉闸门”。

### 确认生效

- **Plugins** 里能看到 **澄清闸门** 及其图标。
- 新会话系统提示词包含 `# Clarification protocol`。
- 工具列表出现 `record_task_intent`。
- 未声明意图就执行一条破坏性命令，应被拒绝并提示下一步。

## 使用

### 正常回路

```mermaid
flowchart LR
  A["模糊指令"] --> B["record_task_intent<br/>复述任务"]
  B -->|"mode: execute"| C{"不可逆<br/>工具调用？"}
  B -->|"mode: ask"| D["问题卡<br/>2–4 个选项"]
  B -->|"mode: object"| E["异议卡<br/>证据 + 选项"]
  D --> B2["带着所选方案重新声明"]
  E --> B2
  B2 --> C
  C -->|"已声明"| F["执行"]
  C -->|"未声明"| G["闸门拒绝一次<br/>并给出指引"]
  G --> B
```

### 声明意图

```jsonc
// mode: "execute" —— 理解明确
{
  "goal": "归档 migrations/ 而不是删除它",
  "out_of_scope": ["发布历史", "部署脚本"],
  "assumptions": ["测试保持原位"],
  "mode": "execute"
}
```

工具会回显已存储的声明，并带上历史先例：

```text
[active] Task intent: archive migrations/ instead of deleting it
Excluded: release history; deploy scripts
Assumed: tests stay where they are
Precedents from earlier sessions (defaults, not locks):
- trim the repository by archiving migrations | mode=execute | decided: archive
```

### 选项卡与异议卡

`ask` / `object` 生成的就是上文那两张卡。卡片走 DSH 原生用户问题通道，因此在 Web、Desktop、ACP、headless 各类 profile 中都能用，插件不附带自定义前端。

### 闸门触发时

拒绝是工具结果，不是回合失败：

```text
被澄清闸门拦截：「pwsh」会删除文件、目录或其内容，而本条指令还没有声明任务意图。
被拦截的调用： Remove-Item -Path build -Recurse -Force

先声明你的理解，再重试同一调用：
- 调用 `record_task_intent`，填写 `goal`、`out_of_scope`、`assumptions`、`mode`；…
```

读作「还缺一步」：补声明，重试，同一调用就会通过。

## 配置

所有字段可选且有默认值。在 profile 的 `cordis.patch.yml` 中修改：

```yaml
# ~/.dsh/profiles/<profile>/cordis.patch.yml
- id: clarify
  name: dsh-plugin-clarify
  config:
    enabled: true
    prompt:
      enabled: true          # 注册协议段落
      prefix: ''             # 你自己的规则，追加在协议之前
    gate:
      mode: deny             # deny | ask | off
      defaults: [delete, publish, destructive]   # 另可加 privilege、all
      rules: []              # 追加 { tool, pattern, reason } 规则
      exemptTools: [record_task_intent, ask_user_question]
    memory:
      enabled: true
      path: ''               # 空 → <DSH_HOME>/plugin-data/dsh-plugin-clarify/memory.json
      maxRecords: 200
    questions:
      memoryHints: true      # 相似问题附「上次你选择了 X」
      approvalContext: true  # 审批卡内附声明
      locale: zh             # en | zh
```

| 键 | 默认值 | 说明 |
|---|---|---|
| `enabled` | `true` | 总开关；`false` 保持安装但不生效。 |
| `prompt.enabled` | `true` | 注册澄清协议段落。 |
| `prompt.prefix` | `''` | 追加在默认协议之前。 |
| `gate.mode` | `deny` | `deny` 拒绝一次并给出指引；`ask` 挂起等一次审批；`off` 关闭闸门。 |
| `gate.defaults` | `[delete, publish, destructive]` | 内置规则类别；`all` 额外启用 `privilege`。 |
| `gate.rules` | `[]` | 自定义规则：`{ id?, tool, pattern?, reason }`，`pattern` 匹配调用参数中的字符串。 |
| `gate.exemptTools` | `[record_task_intent, ask_user_question]` | 永不被闸门拦截的工具。 |
| `memory.enabled` | `true` | 跨会话保存声明与已回答问题。 |
| `memory.path` | `''` | 覆盖记忆文件路径。 |
| `memory.maxRecords` | `200` | 每个列表容量，超出丢弃最旧记录。 |
| `questions.memoryHints` | `true` | 给相似问题加先例说明。 |
| `questions.approvalContext` | `true` | 在受控审批中附声明与命中规则。 |
| `questions.locale` | `en` | 生成的问题、拒绝、审批原因与规则后果语言：`en` 或 `zh`。 |

未知字段会在加载时直接报错——安全设置里的拼写错误不该悄悄退回默认值。

> **关于配置表单：** 插件零依赖，`Config` 是手写 Standard Schema 而非原生 Schemastery 图，因此 Plugin Manager 把本行显示为 `unsupported`、不渲染表单；请在 `cordis.patch.yml` 中配置。

### 内置不可逆规则

| 类别 | 匹配 |
|---|---|
| `delete` | 命令位置上的 `rm` / `rmdir` / `unlink` / `shred`；PowerShell 的 `Remove-Item` / `Clear-Content` / `ri` / `del` / `rd`；`delete_file`；`git clean` |
| `publish` | `npm` / `pnpm` / `yarn publish`、`twine upload`、`cargo publish`、`gem push`、`gh release create`、`vercel --prod`、`fly deploy`、`wrangler deploy`、`netlify deploy` |
| `destructive` | 对表/库/模式的 `DROP` / `TRUNCATE`；`mkfs`；`dd of=/dev/…`；`git push --force`；`Format-Volume`；递归 `Remove-Item` |
| `privilege`（默认关闭） | `sudo`、`Start-Process -Verb RunAs`、`Set-ExecutionPolicy` |

匹配对象是参数里的人类可读字符串：`cd build; rm -rf dist` 会被拦，`echo "rm -rf"` 不会。

```yaml
# 追加项目级规则
gate:
  rules:
    - id: migrate-down
      tool: pwsh
      pattern: '\bmigrate\s+down\b'
      reason: '回滚生产数据库'
```

## 工作原理

```mermaid
flowchart TB
  subgraph prompt["第一层 — 提示词"]
    P["system prompt 段落<br/>澄清协议"]
  end
  subgraph mechanism["第二层 — 机制"]
    T["record_task_intent"]
    G["tools/pre-execute 闸门"]
    Q["user-questions/request"]
    A["approval/request"]
  end
  subgraph memory["第三层 — 记忆"]
    M["memory.json<br/>声明 + 已回答问题"]
  end
  P --> T
  T <--> M
  Q --> T
  G --> T
  A <--> T
```

- **提示词层**说明协议。成本最低，但只是建议。
- **机制层**强制执行。闸门挂在 `tools/pre-execute`，模型忘记提问也会被拦住；声明与提问是同一次工具调用，所以“展示的理解”不会和“记录的理解”漂移。
- **记忆层**是派生缓存。声明是记录下来的工具结果，决策是记录下来的问题答案——模型看到的一切都能从会话日志重建。文件只承载单个会话看不到的东西：**别的会话**当时怎么处理相似歧义。文件损坏或缺失只会退化为“再问一次”，不会破坏会话。

项目结构：

```text
dsh-plugin-clarify/
├── index.js              # 插件入口：三层装配、注册、生命周期
├── lib/
│   ├── protocol.js       # 系统提示词段落
│   ├── gate.js           # 规则、匹配、拒绝/审批文案（中英）
│   ├── state.js          # 每 Agent 的 active/stale 声明
│   ├── questions.js      # 问题增强 + 答案→记忆配对
│   ├── memory.js         # 有界、原子写入的 JSON 存储
│   ├── text.js           # 分词、相似度、参数扁平化
│   └── config.js         # Standard Schema 配置与默认值
├── tools/record-intent.js
├── locale/               # Plugin Manager 显示元数据（en、zh）
├── docs/                 # 详情文档 + 功能示意图
└── test/                 # 85 个用例，仅用 node:test
```

## 开发

```bash
node --check index.js   # 语法检查
node --test             # 85 个测试，无需框架
```

测试覆盖：配置校验、规则匹配（含 `echo "rm -rf"` 这类误报）、相似度与中文分词、记忆容量与损坏恢复、声明失效、问题增强与配对，以及用假 Host 复现真实 `agent/created` payload 与事件形状的装配测试。

## FAQ

**会不会一直打断我？**
不会。闸门只碰不可逆调用，只读操作和普通编辑照常；声明每条指令一次，已放行调用的近似重试会豁免；记忆会随时间减少重复提问。

**我选错选项怎么办？**
卡片是决策面板，不是考试。任何选择都会随声明记录，下一次相似任务以“显式假设”的形式从那个先例出发——可以随时纠正，不是锁死。

**如果错的是用户呢？**
这正是 `mode: "object"` 的用途：证据、后果、替代方案，决定权交回人类。你坚持，它就照做——但不可逆操作仍要过安全闸门。

**会不会干脆不让 Agent 干活？**
不会。默认 `deny` 只拒绝一次并明确告诉模型下一步，指令不会被静默丢弃。

**记忆在哪，怎么清？**
`<DSH_HOME>/plugin-data/dsh-plugin-clarify/memory.json`。删除即重置；`memory.enabled: false` 可关闭持久化。

**子 Agent 能问用户吗？**
不能——DSH 拒绝委托调用者。工具会记录声明，并提示子 Agent 在最终结果里报告未决决策。

## 已知限制

- **替换插件文件后需要重启**才能加载新代码；配置重载会重新挂载闸门，但不会热更新已加载的模块。
- **闸门匹配的是参数而非语义。** 混淆或非常规命令可能漏拦；可补 `gate.rules`，或用 `gate.mode: "ask"` 加人工兜底。
- **相似度是词法级别。** 词元重叠（英文词、中文二元组）可能漏掉换说法的先例——只会削弱提示，不会削弱闸门。
- **`gate.mode: "ask"` 依赖审批应答器。** 审批不可用时按失败关闭处理；该路径在实测会话中因审批被自动拒绝而未覆盖，仅有单元测试。
- **记忆读取是进程内的。** 启动时加载、每次记录写入；别的进程同时改同一文件时最后写入者胜。

## 许可证

[MIT](LICENSE)

---

为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 而建。欢迎 Issue 与 PR；请附上能复现问题的会话日志片段。
