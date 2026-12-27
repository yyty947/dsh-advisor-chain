# 架构

> 活文档：描述 dsh-advisor-chain（Second Opinion）当前的工作方式、对宿主的依赖、以及关键决策的理由。改动架构时同步更新本文。用户向说明见 `README.md`，变更见 `CHANGELOG.md`。

## 1. 一句话

主模型调用 `second_opinion` 工具 → 插件启动一个**只读的 DSH 原生子代理**（顾问），把当前会话的有界抄本（或仅问题与背景）交给它 → 顾问在 read-only 沙箱里读文件核实、作答 → 结果作为工具结果交回主模型，并在对话里渲染成卡片。

## 2. 模块

```
src/
  index.ts              插件入口：注册工具、系统提示段、子代理监听、设置 auto:false
  config.ts             Config schema（宽松）、normalizeConfig、迁移
  i18n.ts               宿主侧字典（zh/en）与语言判定（0.4.0 起）
  prompt.ts             给主模型的系统提示段
  pressure.ts           重复提问压力追踪（硬触发）
  transcript.ts         抄本：派生消息 → 有界文本
  advisor/
    types.ts            宿主依赖的窄接口（HostServices），测试用假实现
    preamble.ts         顾问任务提示：固定前言 + 用户人格 + 问题
    start.ts            校验（白名单 / 模型路由 / 档位）→ startActivation
    identify.ts         subagent/start 监听：识别顾问子会话 → read-only 沙箱 → 观察；注册表
    observe.ts          子会话观察：request-finish 失败采集、正文进度、turn/end
    result.ts           结果分类：stopReason / SubagentError.code / 超时规则
    followup.ts         追问：校验线程 → sendMessage → 等 turn/end → 读回答
  tool.ts               second_opinion：参数、输出契约、编排（链 / 双意见 / 追问）
  legacy/shim.ts        旧事件类型的只读垫片（不抛错）
  client.ts             浏览器半：设置页、toolview 卡片、旧卡片回放、i18n
```

宿主半是 ESM（`lib/index.mjs`），在 DSH Host 进程里运行；客户端是 IIFE（`lib/client.js`），通过 `window.__ModuleLoader__` 加载，`react` 从浏览器的模块表取得，不打包。

## 3. 对宿主的依赖（0.4.0-rc.1 上核实；逐项的核对方法见 COMPATIBILITY.md）

| 依赖 | 契约 | 我们怎么用 |
|---|---|---|
| `ctx.subagents.startActivation(spec)` | `provider: 'spawn'`、`delivery: 'caller'`、`agentOptions`（provider / model / reasoningEffort / maxTokens）、`maxDepth`、`prompt: ContentBlock[]` | 启动顾问；`maxDepth = delegationDepthOf(parent) + 1` |
| `SubagentActivation.result` | 失败不 reject，给 `stopReason`（completed / aborted / error / max-tokens / refusal）；自 0.3.0 起对部分结局带 `diagnostic` | 失败原因改从子代理作用域的 `agent/request-finish` 事件采集 `error` 尝试（0.3.0-rc.4 起；之前是 `agent/request-error`） |
| `subagent/start` / `subagent/end` | start 在子代理创建后、首条提示入队前**同步**发出 | 识别顾问子会话、套 read-only、挂观察 |
| `session/event`（全会话） | 每条追加的事件都经它发出，含子会话建立阶段的 `subagent/descriptor`、`sandbox/mode` | `SessionEventLog`（`src/advisor/eventlog.ts`）在内存里保留每个会话日志的头部 + 滚动尾部；descriptor、沙箱回读、追问回答都从这里读。`snapshotEvents()`（宿主已标 deprecated）只剩跟踪器没见到该会话时的回退 |
| 子会话 `subagent/descriptor` 事件 | 在 setup 阶段写入，先于 start；含 `label` | 以 `second-opinion:` 前缀识别自己的子会话；`subagent/start` 的 payload 里没有 label |
| `setSandboxMode(session,'read-only')` | `@deepseek-ai/dsh-sandbox-policy` 导出；日志追加，按会话生效，冷恢复保留 | 只读保证；回读以**会话日志**最后一条 `sandbox/mode` 为准（`overrideOf()` 读的是异步投影，刚追加后可能还是旧值） |
| `ctx.subagents.sendMessage` / `interrupt` | 冷恢复同一子会话；`interrupt` 需 `{kind:'ancestor', agent}` | 追问；超时中止 |
| `ctx.subagentModelSelection.allowedRoutes()` | 宿主的子代理模型白名单；**运行时不强制**，只由模型面向工具强制 | 启动前自查，不绕过 |
| `ctx.llm.resolveModelInfo()` | 模型声明的推理档位 | 未声明的档位忽略并注明 |
| `output.presentationMeta` → `tool/result.meta` → `tool.call.toolview` | 官方的工具卡片通道 | 卡片数据与渲染 |
| `KNOWN_SESSION_EVENT_TYPES` | 读路径对未知且非 ignorable 的事件类型拒绝重建会话；**宿主明确否决了事件名注册** | 只作旧会话的只读垫片，不再写入 |
| `remote.settings.*` / `remote.llm.discoverModels` | 设置页读写与模型发现 | 授权写白名单；登录型账号的模型发现 |

## 4. 关键决策与理由

**顾问用 spawn + 抄本，不用 fork。** fork 的种子止于最后一个 `turn/end`，看不到用户本轮的提问和主模型本轮的工作；本机 JSONL 后端还会把父日志完整复制进子会话。抄本包含当前轮，成本有界，顾问凭只读权限自己读细节。

**只读靠沙箱保证，提示词只是要求。** `subagent/start` 监听里调 `setSandboxMode`，并以日志回读校验；失败则中止本次咨询（fail-closed）。Windows 上沙箱为「部分」级、不约束网络，前言同时写明只读。

**尊重宿主的子代理模型白名单。** 运行时虽不强制，但它是用户在宿主里的明确设置；插件自查并在设置页提供一键授权，而不是默默绕过。

**超时按"静默"判定，不按截止时间。** 顾问只有在连续 `timeoutMs` 内**没有任何活动**时才中止：任何流帧（推理、正文、工具调用增量、用量、块边界）、工具结果、以及进行中的工具调用都算活动。原因是不同模型的策略差异很大——有的先推理几分钟再吐第一个正文字符，有的推理一小段就调工具验证——"到点还没正文"并不说明它卡住，只有真正的静默才是。用户随时可以在子代理面板手动终止，宿主也有自己的请求超时与重试；插件这边只留一个很宽的总时长兜底 `max(3×timeout, 10 分钟)`。被中止时若已有正文，按已输出内容作为截断结果返回。

**`consult_id` = 顾问子会话 id。** 追问复用同一子会话（供应商侧前缀缓存可复用），轮数按子会话里的追问次数计；`maxTokens` 不随冷恢复保留（宿主限制）。

**失败分类表。** `SubagentError.code` 三分：基础设施（容量 / 深度 / draining）立即失败、授权类指向设置、模型类才顺延链。`completed` 但无正文一律算失败。

**不再向会话日志写自定义事件。** 卡片走 `tool/result` 的 `meta`；旧事件只读回放。

**顾问不能再派生。** `maxDepth` 限制的是本次启动的子代理；顾问能否经宿主的 `subagent` 工具再派生取决于宿主的最大深度设置（默认 1 → 不能）。

**重复提问硬触发按归一化文本计数。** 忽略大小写、标点、空白；「继续」类推进短句既不计数也不打断计数；到达阈值时写一条日志。它是提示层面的强制，不拦截回答。

**抄本是过滤过的。** 宿主给主代理的注入内容（技能目录、子代理完成通知、目标通知）整体丢弃，时间/环境快照与说明提醒只留最新一条——一个真实会话里用户真正说的话不到 user 角色文本的 3%。所有历史 `second_opinion` 的调用与结果整段排除：新顾问判断的是对话本身，不是前任顾问对它的结论；要让它回应前任意见，由主模型在 `context` 里引用。被略去的类别计数进入结果回执行和顾问的前言。

**追问是一段有生命周期的线程。** 线程在追问轮数达上限、或主对话自咨询以来推进超过 `followup.maxTurns` 轮时归档，归档后不可再追问并释放内存里的记录与监听。轮数归档只对本次宿主运行期间建立的线程生效（创建时的父会话轮数只在内存里），更早的线程只受轮数上限约束。追问沿用线程创建时的模型，但每次追问重新校验子代理模型白名单。双意见的两位顾问是两个普通线程，可分别追问。

**设置变更必须让模型看见。** 系统提示段每步重建时比对"模型相关签名"（触发模式、默认模式、追问/归档上限、顾问链），变了就在下一步写「【设置已变更】…」并保留最近 3 条；预算、语言、超时这类模型无法据此行动的字段不提示。没用 `agent.inbox.inject()`：它要求宿主内部的 `UserMessage` id/source 约定，风险不值。

**系统提示段的语言按会话锁定。** 一旦判定，只在出现明确单一语言（≥70%）且足够长的消息时切换；中英混排不再让它漂移。

**顾问意见的处理分三档。** 一致或只是补充细节 → 主模型静默融入，不另起说明；明显分歧 → 主模型先自行查证再裁决，但推翻顾问时要用一句话写明分歧点和依据（完全静默会让第二意见失去可审计性，也助长自我合理化）；只有分歧取决于用户的偏好/优先级、或选错代价高且不可逆时才升级给用户，并且避开术语、用几句通俗的话说明利弊（可接 `ask_user_question`）。事实问题自己查，偏好问题不替用户决定——这是升级判据的核心。

**运行中的卡片靠子代理目录找顾问。** 咨询结果出来前没有 meta，但每次咨询都先建子会话再运行，所以客户端用 `session` 作用域的 `useProjection('subagentCatalog')` 取父会话目录里最新的、label 以 `second-opinion:` 开头的 continuable 子会话作为「查看过程」的目标；宿主没有这个注入面时按钮不显示。

**线程兼容水位线。** 每条顾问任务提示以 `[dsh-advisor-chain x.y.z]` 开头（`src/advisor/compat.ts`），子会话日志因此持久记录了创建它的插件版本——这是我们不写自定义事件的前提下唯一的盖章位置。`MIN_THREAD_VERSION` 由人手动维护：只有当追问依赖的东西变了（追问消息格式、线程事实推导、label 方案）才在发版前抬高，并配 CHANGELOG 显著说明。低于水位的线程在下一次追问时归档为只读记录并说明原因（fail-closed，而不是带着过时假设续上）；没有盖章的旧线程视为引入机制的版本；盖章**高于**当前插件（用户降级了）则拒绝但不归档。会话本身在任何版本下都能打开——插件从不写自定义事件。"只读"是工具层面的：用户仍可在子代理面板里手动续写那个子会话（宿主的通道，不经过我们）。

**前言按顾问实际拥有的工具裁剪。** 精简组成下顾问没有 second_opinion / send_message / 子代理工具，前言不再提它们（顾问反馈这些是噪音，读时还要停顿确认），只保留一句通用守卫——它也覆盖了最后一刻回退到继承组成的情况。"你是谁"用正向表述（读者是主代理、回答作为工具结果交付），不再写"忽略让你回复人类的指示"这类防御性句子；只读段写明只读 git 命令可用、被拒的命令不要绕路、asar 路径不可读与 DSH 源码的真实位置——这三条都来自顾问对"时间花在哪"的复盘。

## 5. 文案与语言

客户端（设置页、卡片、横幅、侧栏）的文案走 `src/client/i18n.ts` 的字典，用宿主的 locale 服务注册（`ctx.locale.register(NS, { zh, en, … })`），界面语言切换时随 `locale: NS` 的注册项重渲染；加语言 = 加一份字典。

宿主侧（系统提示段、顾问任务提示、工具结果与失败原因）没有 locale 服务，走 `src/i18n.ts` 自带字典，语言**始终按文本推断**：系统提示段看用户最近一条消息，工具调用看问题与背景（中文字符占比）。插件不提供语言设置——界面跟随 DSH，模型面向的文本跟随对话。工具的参数说明固定为英文（注册时一次写入，与宿主内置工具一致）。顾问人格为空时按语言取内置默认；用户保存过的人格优先于语言判断。

## 6. 成本结构：顾问 preset

顾问子代理若继承主代理的完整组成，会背上整份系统提示（技能目录、全部工具说明、second_opinion 自己的使用边界）和全部工具 schema，包括宿主级注册的 MCP 工具。维护者机器上实测（`scripts/measure-advisor-usage.mjs`，同一句一词的盲审问题）：

| 组成 | 输入 token | 工具 schema | 系统提示 |
|---|---|---|---|
| 继承 | 48,887 | 122 个 / 151,811 字符 | 9,280 字符 |
| 精简 preset | 3,651 | 5 个 / 5,780 字符 | 6,024 字符 |

preset（`src/advisor/preset.ts`）的设计：
- 按**包名**挂载内置包，不受替换工具类插件（如 dsh-ops 改写出厂预设）影响：`tool-fs` 只开 `read` + `readImage`（`write` / `edit` / `applyPatch` 关闭），`tool-fs-search`（grep / glob），`tool-pwsh` / `tool-bash`。这些包是本插件的 **peer**（不是 dependency）：按宿主「bundle 行的包解析」规则，声明为 peer 的行加载宿主自带的那份副本，永远与宿主版本一致。
- 工具掩码是**对全局层的 deny 名单**，不是 allow 名单：限制挂在作用域层上，顾问 agent 看到的是自己的空层 + preset 层，read / grep 与掩码同在 preset 层；allow 名单不能写本层注册的名字，`allow: []` 则会把 preset 自己的工具一并挡掉。deny 名单用 `ctx.tools.getAll()`（不带 scope = 非作用域视图，preset 自己的工具不会混入）枚举宿主级工具（MCP、second_opinion、plugin manager…），监听 `tools/change` 动态重算，因为 MCP 工具可能在插件激活后才注册。它只管**可见性**（成本）。
- **执行守卫是硬保证**：DSH 0.3.0 起，代理自己作用域里注册的工具（Computer use 给每个代理加的 `cua_run_code`）不受任何祖先层 `restrict()` 约束。preset 层用 `ctx.tools.guard()` 注册一道只能拒绝的守卫，按执行代理的作用域链评估，顾问只能执行精简工具集，无论工具由哪一层、何时注册。
- 不挂：技能目录、规划、委派、todo、ask-user、web、cordis、present、office、plugin-manager。`agent-instructions`（项目的 AGENTS.md，上限 64KB）不挂。
- 我们的系统提示段对顾问会话返回空串（按会话记录的 preset 判断；宿主没有 presetForSession 时退化为顾问也能看到该段——无害，前言已声明继承内容不适用）。
- 启动前 `ctx.agentPresets.resolve(id)`，preset 激活失败则回退为继承主对话组成，原因写进结果注记（宿主不落日志，这是唯一的可见诊断通道）；设置「顾问组成」可强制「继承」。
- 残留（都是提示段 / 代理自有工具，preset 裁剪不掉）：宿主级的 MCP **说明段**（Github / Stitch 的使用指引，约 2k token）；**DSH 0.3.0 起，开启「电脑操作」的 profile 会给每个代理加 `cua_run_code` 及其操作指引（约 16.5k 字符，占顾问系统提示的 73%）**——守卫保证它执行不了，但说明和 schema 仍进上下文。实测（0.3.0-rc.2 + 电脑操作开启）：顾问首次请求输入约 **9k token**，而 0.2.x 上不开电脑操作是 3,651。不开电脑操作的 profile 不付这笔钱。等宿主提供按 preset 裁剪提示段 / 退出 CUA 的机制。

## 7. 诊断

宿主自己不落日志文件，也没向第三方插件开放 Remote（typert 贡献的生成与挂载是宿主仓库内部管线），所以诊断分两半：

- **宿主半**（`src/hostlog.ts`）：插件的每行诊断日志进一个 500 行的内存环形缓冲，同时追加到 `~/.dsh/dsh-advisor-chain/host.log`（1 MB 轮转）。写入是尽力而为。每次咨询的结果通过 `hostDiag()` 捎上"自上次咨询以来"的日志行（≤30 行，只进结果 meta，模型看不到）。
- **浏览器半**（`src/client/diagnostics.ts`）：一个不带 `target` 的会话事件定义收集页面见过的每个 `second_opinion` 调用/结果（注册表要求 `target` 与 `buildViewNode` 成对，所以纯收集器不能声明 `target`；注册包在 try/catch 里——注册表契约问题只丢便利功能，不能拖垮插件）。设置页弹窗展示/复制/导出 Markdown 报告：环境 + 每次咨询的事实 + 捎来的宿主日志行。**用户原文默认不导出**（只给字数），需手动勾选；回答正文从不包含。

## 8. 已知限制

- 追问后宿主会向父对话投递一条内容相同的子代理完成通知；宿主的通用子代理模板也鼓励 `send_message`，前言已禁止，但不同模型可能偶尔照发。
- 顾问子会话会在磁盘上累积：宿主没有删除会话的公开 API（持久化服务只有 `create / open / stat / list`），插件无法自行清理；子会话很小且被宿主从会话列表隐藏。
- 卡片没有父对话内的实时滚字（`ToolRunContext` 无进度通道），过程在子代理面板查看。
- 抄本是文本化的：图片 / 附件以占位符呈现，工具输出按单条上限截断。
