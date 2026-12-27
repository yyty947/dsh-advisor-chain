# 宿主升级回归清单

DSH 几乎每天发版，且多为预发布。每次升级宿主后、以及每次抬高 `engines.dsh` 下限前，按本清单核对。所有条目都对应插件依赖的某个具体宿主行为，行为一变就会出错。

## 1. 静态核对（升级后立刻做）

| # | 依赖 | 核对方法 | 变了会怎样 |
|---|---|---|---|
| 1 | `@deepseek-ai/dsh-subagent` 导出 `SubagentRuntime`、`foldSubagentDescriptor`、`delegationDepthOf`、`SubagentError` | 读 `app.asar/dsh/node_modules/@deepseek-ai/dsh-subagent/lib/index.js` 末尾的 `export { … }` | 插件加载失败（import 不存在的导出） |
| 2 | `@deepseek-ai/dsh-sandbox-policy` 导出 `setSandboxMode` | 同上 | 同上 |
| 3 | `subagent/start` 在子代理创建后、首条提示入队前同步发出；`subagent/descriptor` 在 setup 阶段写入 | 读 `dsh-subagent/src/manager.ts`，搜 `subagent/start` 与 `appendDelegatedPolicyOverrides` | 顾问识别不到 → fail-closed 中止咨询；或有子会话未被套 read-only（有回读校验兜底） |
| 4 | `overrideOf()` 读异步投影；日志里的 `sandbox/mode` 事件是权威 | `dsh-sandbox-policy/src/index.ts` | 只读回读误判 |
| 5 | `KNOWN_SESSION_EVENT_TYPES` 未被 `Object.freeze`；读路径对未知非 ignorable 类型仍拒绝重建 | `dsh-session/src/known-event-types.ts`、`surface.js` 的 `surfaceOpOf` | 垫片退化为日志告警；旧会话打不开 |
| 6 | `Session.snapshotEvents()` 已标 `@deprecated`，目前只作回退（跟踪器没见到该会话时）；主路径是 `session/event` 是否对**每条**追加事件（含子会话建立阶段的 `subagent/descriptor`、`sandbox/mode`）都发出 | 在宿主源码里搜 `session/event` 的 emit 点；冒烟第 7 条（追问） | 追问被拒为「不是本插件建立的线程」或顾问识别退化到 pending-start 回退 |
| 7 | `tool.call.toolview` keyed slot；`block.args` 为 `PartialArguments` 读取器；`block.meta` 携带 `presentationMeta` | `dsh-client-ui-tool/src/client/contract/slots.ts`、`tool/ToolCallTree.tsx` | 卡片不渲染或参数读不到 |
| 7a | `uiConversation.events.register` 的定义：`target` 与 `buildViewNode` **必须成对**，只给 `target` 会在注册时抛错——而 `apply` 里未捕获的异常会让整个插件（工具、设置页、卡片）都加载失败 | `dsh-client-ui-conversation` 的事件注册表 | 0.5.1 开发期实际发生过：诊断定义只声明了 `target`，重启后插件整体没加载。现在两处事件注册都包在 try/catch 里，只退化为"没有该便利功能" |
| 8 | `remote.settings.update` 为 merge 语义、数组整体替换；`SettingsConflictError` 文案 | `dsh-settings/src/index.ts` | 设置页保存 / 授权异常 |
| 9 | `settings.section.icon` slot 存在 | 同 7 | 侧栏回退默认齿轮（无害） |
| 10 | `engines.dsh` 用 `semver.satisfies(v, range, { includePrerelease: true })` 评估 | `dsh-app-boot` 源码 | 范围判断偏差；跑 `node scripts/verify-peer-range.mjs` |
| 11 | 宿主的 locale 服务：`ctx.locale.register(ns, { zh, en, … })` / `bind(ns)`；`settings.section` 注册项的 `label` 可为 thunk、`locale` 选项触发重渲染 | `dsh-client-locale/src/client/index.ts` | 客户端文案回退为中文 |
| 12 | 是否出现了删除会话的公开 API（目前持久化服务只有 `create / open / stat / list`） | `subsystems/persistence.md` 的 `SessionPersistence` 表 | 出现后可做顾问子会话清理（见 CHANGELOG 计划） |
| 13 | 掩码枚举全局工具用 `ctx.tools.getAll()`（0.3.0 移除了 `definitions()`）：不带 scope 读**非作用域视图**，preset 自己的工具在 preset 作用域层、不会混入；root 注册表未就绪时抛错，`setRoot()` 会发 `tools/change` 触发重算 | `dsh-tools/src/index.ts` 的 `getAll` / `visible` | 顾问看得到全部宿主工具（成本与越权面变大）；或启动早期崩溃 |
| 14 | **代理自己作用域里注册的工具不受任何祖先层 `restrict()` 约束**（0.3.0 起 Computer use 在 `agent/created` 时给每个代理加 `cua_run_code`）；执行守卫 `ctx.tools.guard()` 按**执行代理的作用域链**评估、只能拒绝——这是唯一的硬保证 | `dsh-tools/src/index.ts` 的 `checkGuards`、`dsh-cua/src/tool-registration.ts` | 顾问能操作桌面 / 未来任何按代理添加的工具；必须靠守卫而不是可见性掩码 |
| 15 | 客户端设置页 slot 由 `@deepseek-ai/dsh-client-ui-settings` 声明（`dsh-client-ui-settings-plugins` 已不存在）；`settings.section` / `settings.section.icon` 注册形态（`id` / `order` / `label` thunk / `locale`）未变 | 该包 `src/client/contract/slots.ts` | 客户端 inject 一个不存在的包 → 设置页整页不显示 |
| 16 | preset 的行按**包名**挂载：按“bundle 行的包解析”规则，声明在 `dependencies` 的包会加载我们依赖解析出的副本，声明在 `peerDependencies` 的才加载宿主自带的那份。四个工具包因此放在 peer（+dev） | 升级指南 `bundle-row-package-selection` | 行跑的是与宿主版本不匹配的工具包副本 → preset 损坏、回退继承 |
| 17 | pnpm 11 的设置在 `pnpm-workspace.yaml`：`allowBuilds`（esbuild 的 postinstall）与 `minimumReleaseAgeExclude`（DSH 预发布包太新）；不再读 `package.json` 的 `pnpm` 字段 | `pnpm install` 的退出码与输出 | 安装失败或 esbuild 二进制缺失 → 构建 / 测试跑不起来 |
| 18 | 「查看过程」地址 `dsh-resource://subagentchat/session/<child>?parent=<父>&mode=continuable`；`ctx.sidebarRight.openResource(address)` | `dsh-client-ui-subagent/src/client/sidebar-chat/index.tsx` | 按钮点了没反应或打开空白 |
| 19 | 子会话的模型请求失败从 **`agent/request-finish`** 事件采集（0.3.0-rc.4 **之后**取代了 `agent/request-error`；每次尝试后都派发，`reason.kind` 为 `error` / `aborted` 时带 `reason.failure`） | `dsh-agent/src/runtime-types.ts` 的 `RequestFinishPayload`；`node scripts/surface-check-asar.mjs`（从源码推导订阅的事件名逐个核对） | 顾问失败时拿不到任何供应商侧原因（监听器静默不被调用——编译器不会报错） |
| 20 | 卡片用到的 `--dsw-*` 主题变量在宿主里仍有定义 | `node scripts/design-token-check.mjs`（要 Electron 运行时） | 元素没有背景色 / 边框色 |

## 2. 冒烟（装上新宿主后，在短会话里做）

0. `host.log` 末尾有 `advisor preset tool mask: denying N host-level tools` **和** `advisor preset tool guard: only read, read_image, glob, grep, pwsh/bash may execute`；插件管理器里本 bundle 没有 `incompatible-version`。
1. 盲审模式咨询一次：顾问作答，卡片显示模型 / 完成。
2. 让顾问尝试写文件：应被沙箱拒绝（`file access denied under read-only mode`）。
2b. 让顾问用 pwsh 输出一行中文：**会乱码**（宿主只读沙箱的已知问题，见 LEDGER #15），stderr 固定两行“无法创建类型”报错。若哪天中文输出正常了，说明宿主修了——届时把前言里那条“非 ASCII 输出会乱码”的提示删掉。
2a. 让顾问调用一次 `cua_run_code`（程序只写 `return 1`）：应被守卫拒绝，报错以 `The Second Opinion advisor is read-only` 开头。
3. 追问一次：卡片显示「追问 1」，顾问记得上一轮。
4. 继承模式咨询一次：结果 notes 里的抄本省略 / 截断计数合理。
5. 打开一个 0.3.9 期间咨询过的旧会话：能打开，旧卡片带「旧版记录」徽章。
6. 设置页：链条目状态、授权按钮、横幅（若未.dismissed）、保存。
7. 咨询后追问一次：顾问记得上一轮（跟踪器从 `session/event` 读到了子会话的 descriptor 与回答）。

> 2026-12-14 在 **0.3.0-rc.2** 上按本清单核对并通过（第 0、1、2、2a、3、7 条实测；其余条目静态核对）。这次升级断掉的只有第 13、14、15、16、17 条，其中第 14 条是真实越权面：冒烟时顾问的工具列表里出现了 `cua_run_code`。
>
> 2026-12-27 在 **0.4.0-rc.1** 上核对（`node scripts/guide-delta.mjs v0.3.0-rc.2` 列出 46 条变更，命中第 19、20 条）。教训重复了一次：依赖升上去以后 typecheck 和全部测试都是绿的，但 `agent/request-error` 已被移除，监听器只是**静默不再被调用**——字符串事件名编译器看不见，只能靠面核对（`scripts/surface-check-asar.mjs`）。

## 3. 抬高 `engines.dsh` 下限时

- 在 `upgrade-guide/` 里逐条确认用到的 API 的引入版本（见 CHANGELOG 0.3.10 的核实方法：`vX/<topic>/guide.md` 描述的是 **X 版本之后**的行为）。
- 同步修改 `package.json` 的 `engines.dsh` 与全部 `@deepseek-ai/dsh-*` peer 范围，更新 `scripts/verify-peer-range.mjs` 的用例表，跑一遍。
