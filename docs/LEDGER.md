# 功能清单：受阻、放弃与折中

这里记录**想做但没做成、或只能折中**的功能，以及每一项当时被什么挡住。DSH 出大版本（或预发布大版本）时按本文回顾一遍：宿主可能已经给出了新的口子。回顾只出结论，是否实施由维护者确认。

## 怎么回顾

1. 读升级指南：`<安装目录>/docs/upgrade-guide/README.md`（Desktop 在 asar 里，用支持 asar 的读取工具），从上次的版本目录读到目标版本的前一个。
2. 跑取证脚本（都只读）：
   - `node scripts/surface-check-asar.mjs` —— 插件依赖的 38 个宿主面逐个对着**运行中宿主**的包核对（要用宿主的 Electron 运行时并设 `ELECTRON_RUN_AS_NODE=1`）。这一步最省事，先跑它。
   - `node scripts/ledger-review.mjs` —— 查我们依赖的包（`node_modules` 里的当前版本）里与清单各项有关的接口。
   - `scripts/ledger-review-asar.mjs` —— 同上，但查宿主自带、我们不依赖的包（同样要 Electron 运行时）。
   - `node scripts/advisor-system-prompt.mjs <子会话日志>` —— 打印顾问系统提示的分段大小，量成本类条目（#5）。
3. 对下表每一行核对「解除条件」；成立的写进本文的「复核记录」，并给出候选实施项。
4. 顺手跑 `docs/COMPATIBILITY.md` 的静态核对与冒烟——回顾和兼容性核对是同一类工作。

## 清单

状态：**受阻** = 宿主没有所需能力；**折中** = 用别的方式达到了部分效果；**放弃** = 主动不做（附理由）。

| # | 功能 / 实现 | 状态 | 当时的限制 | 现在怎么做（折中） | 解除条件 |
|---|---|---|---|---|---|
| 1 | 顾问子会话清理 | 受阻 | 没有删除会话的公开 API（持久化服务只有 create / open / stat / list）。0.4.0 起有 `deleteSession`，但它拒绝删除“创建者仍然存在”的子代理会话——主对话还在时删不了顾问子会话 | 不清理；靠追问归档释放观察监听 | 宿主允许删除创建者仍在的子会话 |
| 2 | 宿主侧文案接入官方 locale | 受阻 | locale 服务只在浏览器半 | 宿主侧文案按用户消息自动判断语言（`src/i18n.ts`） | 宿主提供 Host 侧 locale 服务 |
| 3 | 客户端触发宿主动作（「测试这条链」按钮、诊断实时读取） | 受阻 | Remote 命名空间由客户端装配在构建期静态选定，第三方插件无法声明 | 诊断信息随工具结果 meta 捎带 + `host.log` 文件 | 宿主允许插件声明 Remote / 事件通道 |
| 4 | 运行中的卡片实时进度（滚字） | 受阻 | 工具执行期间宿主到客户端没有进度通道 | 运行中只显示状态与「查看过程」（打开顾问会话看过程） | `ToolRunContext` 提供进度上报 |
| 5 | 裁剪宿主级提示段（MCP 说明、Computer use 指引） | 受阻 | 提示段不是工具，不按 preset 裁剪；CUA 给每个代理都注册工具，没有按 preset 退出的配置 | 照付成本；设置页写了一句提示 | 宿主允许 preset 裁剪提示段 / 退出 CUA |
| 6 | 宿主委派说明与「读者是主代理」冲突 | 受阻 | 委派说明写死在子代理创建处（“answer the human user in your reply”），不可定制 | 前言用正向表述覆盖 | `startActivation` 允许定制委派说明 |
| 7 | 靠 label 识别自己的子会话 | 折中 | `subagent/start` 的 payload 没有 label | 读子会话 `subagent/descriptor` 的 `second-opinion:` 前缀 | payload 携带 label |
| 8 | 失败原因直接来自 `activation.result` | 折中 | 本地结果没有 diagnostic；真实原因在子会话的 `agent/request-finish` 事件（`error` 尝试；0.3.0-rc.4 之前是 `agent/request-error`）里 | 监听子会话的请求错误并归类 | 结果携带供应商失败原因 |
| 9 | 读取会话事件的新 API | 折中 | `snapshotEvents()` 已标 deprecated | 主路径用 `session/event` 跟踪器；`snapshotEvents()` 只作回退 | 跟踪器覆盖所有场景后移除回退 |
| 10 | ≤0.3.9 旧会话的自定义事件 | 折中 | 宿主不接受自定义事件名注册；未知且非 ignorable 的事件会让会话打不开 | 加载期只读垫片 + `scripts/repair-legacy-sessions.mjs` | 用户普遍运行过修复脚本后移除垫片 |
| 11 | 子代理模型白名单由运行时校验 | 折中 | `startActivation` 的运行时不校验白名单 | 启动前自己查 `allowedRoutes()`，追问时重校验 | 运行时校验并返回明确错误 |
| 12 | 只读沙箱的同步回读 | 折中 | `overrideOf()` 读的是异步投影，刚追加后可能还是旧值 | 以会话日志最后一条 `sandbox/mode` 为准 | 提供同步、权威的回读接口 |
| 13 | 归档线程真正「只读」 | 受阻 | 没有锁定子会话续写的 API；用户可在子代理面板手动续写 | 工具层面拒绝追问 | 宿主提供会话级续写锁 |
| 14 | 用 fork 代替抄本 | 放弃 | fork 子代理不能带自己的 preset（会失去精简工具集与执行守卫），且在本机 JSONL 后端复制父日志。0.4.0 起 fork 已能继承到当前步之前的事件，但这一点没变 | spawn + 有界抄本 / 盲审 | fork 子代理可带自己的 preset |
| 15 | Windows 下 pwsh 的启动噪音与非 ASCII 乱码 | 折中 | 只读沙箱用受限令牌拉起 pwsh，PowerShell 自动进入受限语言模式；宿主给每条命令拼的 UTF-8 编码前导（`[System.Text.UTF8Encoding]::new($false)` × 2）在该模式下必然报错 → 固定两行“无法创建类型”；前导失效后输出按系统代码页写出，而收集器固定按 UTF-8 解码 → **中文等非 ASCII 输出乱码**（2026-12-20 实测复现：`中文输出测试 ✓` → 一串替换字符加问号） | 前言预告噪音，并明确告诉顾问看文本用 read / grep / glob、pwsh 只跑 ASCII 输出的命令 | 宿主修正前导（包 try/catch 可消掉报错；乱码还需收集器按代码页解码或别的方式固定编码）。已核实的事实与修法方向见本行，可作为向宿主反馈的材料 |
| 16 | 用自定义会话事件记录咨询元数据 | 折中 | 宿主否决了事件名注册 | 元数据放在工具结果的 `presentationMeta` 里 | —（已稳定，不建议再改） |
| 17 | 结构化输出（schema 参数） | 放弃 | — | 返回自由文本 | 除非出现明确用例 |
| 18 | 双意见不可分别追问 | 已解决 | — | 0.5.1 起每半个线程可分别追问 | — |
| 19 | 运行中的卡片没有「查看过程」 | 已解决 | 结果出来前没有 consult_id | 0.5.1 起从父会话的子代理目录投影找正在运行的顾问 | — |
| 20 | 顾问不出现在模式选择器里 | 受阻 | 顾问的精简组成必须是一个已注册的 agent preset，而宿主把**所有**已注册的 preset 列进模式选择器；`PresetDefinition` 没有「隐藏 / 内部」标记，选择器唯一的过滤是「需要编码工具的模式只对开发者显示」 | 名字和说明写明它是内部组成、请勿选作模式（误选后 Agent 只剩只读工具且无法咨询） | preset 定义提供隐藏 / 内部标记 |

## 复核记录

### 2026-12-14 · 0.2.3-alpha.2 → 0.3.0-rc.2

取证：`scripts/ledger-review.mjs` + `scripts/ledger-review-asar.mjs`，升级指南 `v0.2.3-alpha.2` … `v0.3.0-rc.2`。

| # | 结论 | 依据 |
|---|---|---|
| 1 | **有替代方案**：仍无删除 API，但宿主有 `ctx.workspaceRegistry.archiveSession(sessionId)`（归档：从会话列表隐藏并停止其工作）。可做「线程归档时顺带归档子会话」。**待验证**：归档后「查看过程」还能否打开该会话；追问已归档的子会话是否被拒 | `dsh-workspace/src/index.ts` |
| 2、3、4、6、7、11、12、13、14 | 无变化，维持折中 | `SubagentRunInfo` 仍只有 runId / provider / parentSessionId / id / local；委派说明仍写死；`dsh-tools` 无进度通道；Remote 仍为构建期静态装配 |
| 5 | **变差**：0.3.0 把 Computer use 并入内置，给每个代理加 `cua_run_code` 与约 16.5k 字符的指引（顾问输入约 9k token，原 3.7k）。且它注册在代理自己的作用域，不受任何 `restrict()` 约束——已用执行守卫堵住越权，成本裁不掉 | `dsh-cua/src/tool-registration.ts`；`docs/ARCHITECTURE.md` 成本节 |
| 8 | **部分改善**：`activation.result` 新增 `diagnostic`（记账轮失败、用户停止等结局）；供应商失败原因仍要读子会话的 `agent/request-error` | `dsh-subagent/src/activation.ts` |
| 9 | `snapshotEvents()` 仍在（多了 fromSeq / toSeq 参数）；维持现状 | `dsh-session/src/session.ts` |
| 10、15 | 无变化（冒烟确认 pwsh 噪音仍在；未知非 ignorable 事件仍被拒绝） | — |

**候选实施项 → 决定（2026-12-20）**

- **R1（已在 0.7.0 实施）**：子会话没有收集到请求错误时，把 `activation.result.diagnostic` 并入失败原因，避免“顾问失败：未知”。
- **R2（不做）**：线程归档时顺带归档子会话。重新评估后收益很小——不释放磁盘，子会话本就不在主会话列表里；而被归档的子会话可能让「查看过程」打不开。留在清单里等宿主的删除 API（#1）。
- **R3（暂不提）**：向宿主提需求的事暂缓；#5、#20 都是需要宿主开口子的条目，想提时从这两条起草。
- **#20 的折中（已在 0.7.0 实施）**：把 preset 的名字和说明改清楚——内部组成、请勿选作模式。

### 2026-12-20 · 0.3.0-rc.2 → 0.3.0-rc.4

取证：`scripts/surface-check-asar.mjs`（38 个面全部健在；它对打包产物的匹配有假阴性，`remote.llm.*` 另行核实无恙）；升级指南只有 `v0.3.0-rc.2` 四条，rc.3 / rc.4 没有指南。

| # | 结论 | 依据 |
|---|---|---|
| 全部 | **不需要适配**：插件正常加载，守卫在 rc.4 上实测仍拒绝 `cua_run_code` | `host.log` 启动行；冒烟 |
| 5 | **影响面扩大**：Computer use 在 Windows / macOS 默认开启（`cua-default-enabled`），成本问题从“开了该功能的用户”变成所有用户。实测顾问系统提示 23.4k 字符，其中电脑操作指引 17.7k（75%），每次请求约 9.4k token | `scripts/advisor-system-prompt.mjs` |
| 20 | **新发现**：顾问 preset 出现在模式选择器里，可被选成主对话的模式 | 截图；`dsh-agent-preset-registry/src/definition.ts` |

### 2026-12-27 · 0.3.0-rc.4 → 0.4.0-rc.1

取证：`scripts/guide-delta.mjs v0.3.0-rc.2`（46 条变更）、`scripts/surface-check-asar.mjs`、`scripts/design-token-check.mjs`、`scripts/ledger-review-asar.mjs`。

| # | 结论 | 依据 |
|---|---|---|
| 8 | **必须适配**：`agent/request-error` 被移除（0.3.0-rc.4 **之后**；rc.4 本身还有旧事件），改为 `agent/request-finish`（每次尝试后都派发，失败时 `reason.kind` 为 `error` / `aborted`）。依赖升上去后 typecheck 与全部测试仍是绿的——监听器只是静默不再被调用 | 升级指南 `v0.3.0-rc.4/agent-request-finish-event`；`dsh-agent/src/runtime-types.ts` |
| — | 发版前复审（glm-5.4 max 子代理）后的修正：宿主对我们的超时信号、父级取消、用户停止、适配器抛的 `ABORTED` 一律判 `aborted`（`dsh-llm/src/index.ts` 的 `adapterFailureChunk`），所以“中止一定是自己触发的”不成立；`aborted` 的失败现在单独记录，只在不是我们自己中止时才用来说明原因 | `dsh-llm/src/index.ts`、`dsh-llm/src/error.ts` |
| 1 | **仍受阻，原因更精确**：宿主新增 `ctx.workspaceRegistry.deleteSession`（永久删除，JSONL 后端支持、SQLite 不支持），但**对创建者仍然存在的子代理会话拒绝删除**（`WorkspaceSessionDeleteOriginError`）——主对话还在时不能单独删顾问子会话；删除主对话会级联删除它的 subagent 子会话。所以没有独立可做的“清理”功能 | `dsh-workspace/src/index.ts`、其 README 的删除一节 |
| 14 | **维持放弃，理由更精确**：0.4.0 起 fork 能继承到当前步之前的事件（不再缺当前轮），但 fork 子代理不能带自己的 preset——会失去精简工具集、执行守卫和成本优势。要用我们的 preset 就只能 spawn | 升级指南 `v0.4.0-alpha.2/subagent-fork-step` |
| 4、13、20 | 无变化（`dsh-tools` 无进度通道；仍无续写锁；`PresetDefinition` 仍无隐藏标记） | 同上脚本 |
| — | 顺带修正：设置页横幅引用了宿主未定义的 `--dsw-alias-bg-warn`，改为由警告色派生 | `scripts/design-token-check.mjs` |

**候选实施项**：无新增。
