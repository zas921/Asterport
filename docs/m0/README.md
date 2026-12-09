# M0：运行时选型与本地原型验证

记录日期：2026-12-08。状态：本地最小原型已实现，**M0 完整退出条件尚未满足**。

本轮按用户选择只进行本地验证，不连接真实模型或使用既有 Agent 登录状态。结果报告由 `scripts/verify-m0.mjs` 生成，不能将协议替身算作第二个真实 Agent。

## 本轮交付

| 项目 | 结果 |
| --- | --- |
| 工程命名 | 目录 `Asterport`、根包 `asterport`、内部私有包 `@asterport/*` |
| 运行时选型 | Pi Agent Core／Pi AI 1.8.0 为首个托管原型；ACP SDK 2.13.2 为外部协议原型 |
| 后续候选 | LangGraph 1.7.7 优先进入持久控制流实验，Mastra 1.87.0 保留比较；未安装、未实测这两项 |
| 共同契约 | 启动、快照、事件、取消、可选补充输入、能力准入和本地去重 |
| Pi 原型 | 真实 SDK 连接本地合成 HTTP/SSE 模型，验证文本、工具往返、权限与取消 |
| ACP 原型 | 真实 SDK 连接独立合成子进程，验证初始化、会话、权限拒绝、取消与异常 |
| 运行记录 | 进程内日志与事件游标；未实现持久化和重启恢复 |
| 验证入口 | 环境预检、核心 TypeScript 检查、测试套件及两个可执行探针 |

选型依据见 [ADR-0002](../adr/0002-runtime-selection.md)；契约见 [contracts.md](contracts.md)；ACP 的具体范围见 [acp-probe.md](acp-probe.md)。

## 安装与复现

要求 Node.js `>=24.13.0 <25`、pnpm `10.28.2`。在项目根目录执行：

```powershell
pnpm install --frozen-lockfile --ignore-scripts
node scripts/verify-m0.mjs
```

依赖首次安装需要网络，之后本地测试只使用回环 HTTP 和测试子进程。当前依赖无需运行安装脚本。`.npmrc` 将包缓存放在项目 `.local` 中，不依赖个人缓存目录权限。

若机器已有的 pnpm 启动器不可用，可使用本项目验证过的本地引导方式：

```powershell
npm install --prefix .local/tooling-node --no-save --ignore-scripts --no-audit --no-fund --cache .local/npm-cache --registry https://registry.npmjs.org pnpm@10.28.2
node .local/tooling-node/node_modules/pnpm/bin/pnpm.cjs install --frozen-lockfile --ignore-scripts
node scripts/verify-m0.mjs
```

本机曾遇到 pnpm 12.28.0 原生 store operation lock 拒绝访问，故固定已经成功安装并通过 frozen-lockfile 复验的 10.28.2；这不是对所有机器的兼容结论。

统一命令将覆盖更新 [本地验证报告](reports/local-verification.json)，原始诊断位于被忽略的 `.local/verification/`。报告不包含模型凭据、私有路径或原始对话。时间戳为 UTC，文档日期按项目用户时区记录。

单项运行：

```powershell
node scripts/preflight.mjs
node node_modules/typescript/bin/tsc --project tsconfig.json
node --test tests/*.test.mjs
node scripts/probe-pi.mjs --fixture
node scripts/probe-acp.mjs --fixture
```

TypeScript 检查当前覆盖 `packages/**/*.ts` 中的核心契约与准入实现；两个 `.mjs` 适配器由实际执行的集成测试验证，不宣称已完成全量静态类型检查。

## Pi 适配器的执行边界

`PiRuntimeAdapter` 实现共同生命周期接口，输入为文本或 `{ "prompt": "…" }`。它只注册显式给定的模型 provider 与工具，不加载 coding-agent 的个人配置、文件工具或扩展。模型循环由 Pi 提供。

工具请求带稳定的运行内 Operation 身份。工具参数由 Pi schema 验证，通过平台提供的 `authorizeTool` 回调后才执行；默认回调拒绝所有工具。此原型用 `runtime_permission` 模式，允许后由运行时调用受控工具函数，不会再由平台重复执行。异步回调可验证等待期间取消，但当前尚无持久审批记录或 `resolveToolRequest` 审批 UI。

支持运行期间的 `sendInput`，按输入 ID 去重，并拒绝内容冲突、结束后的输入及取消后的输入。Pi 在其轮次边界消费 steering 消息，不能保证调用时立刻打断工具。

原型限制：

- 只验证 OpenAI Chat Completions 文本路径，尚无真实模型、视觉或其他模型 API 的验收。
- 任一工具错误使本轮探针判失败，即使后续模型修正；这是当前保守实验规则，后续应按任务验收与可恢复错误分类完善。
- 轮次上限限制模型继续调用；时长上限发出合作式 abort。若宿主工具或授权回调不响应取消，不能强制终止它，也不能把此上限称为硬隔离或硬预算。
- `fixture: true` 仅允许回环端点，并只供无外部副作用的测试工具使用；它不会自动把任意工具变成沙箱。
- 真实调用的 `stopConfirmed` 保持保守值，成本输出为 `null`；SDK 需要的零价格占位不作为真实价格证据。
- `describe()` 返回 `deploymentApproved: false`、`modelGateway: unsupported`。真实网关路径、权限与能力验收后，才可由可信部署登记层准入。
- M0 探针显式直接调用适配器来产生实验依据。尚无接受任意用户任务的生产派单入口，授权与预算引用也没有接上持久策略存储。

## 本地测试覆盖

| 分组 | 覆盖重点 |
| --- | --- |
| 能力准入 | 模态、原生恢复、工具拦截、部署批准与模型策略；拒绝非法描述 |
| 共同生命周期 | 幂等冲突、句柄关联、取消与完成、事件游标、拒绝不安全输入 |
| Pi＋合成 HTTP | 工具结果回送、参数错误零执行、权限拒绝、追加输入、合作式取消、时长／轮次边界、HTTP 与不完整流错误 |
| ACP＋合成进程 | 协议版本、会话关联、默认拒绝权限、输出限制、进程退出、超时、取消与完成竞争 |

具体数量和最近执行结果以 JSON 报告为准。报告中的 `passed` 仅指上述本地检查，`m0Complete` 始终为 `false`，直到真实实验与持久故障验证满足蓝图条件后修改验证定义。

## 后续真实连接入口

本轮未执行下列真实调用。配置准备好后，可以使用专用测试模型执行一次纯计算工具冒烟；凭据只在本机环境变量中配置：

| 环境变量 | 含义 |
| --- | --- |
| `ASTERPORT_MAGPIE_BASE_URL` | 明确的兼容 API 基础地址，通常含 `/v1` |
| `ASTERPORT_MAGPIE_API_KEY` | 专用测试凭据 |
| `ASTERPORT_MAGPIE_MODEL` | 完整模型 ID，不截断 provider 前缀 |

```powershell
node scripts/probe-pi.mjs --check-live-config
node scripts/probe-pi.mjs --live
```

第一条只报告配置是否存在；第二条会连接配置的端点并可能产生模型费用。这里只验证一次 `sum(2, 3)`，不等于蓝图要求的两个固定模型各至少 50 轮工具实验。真实 ACP 对端的显式配置与 dry-run 入口见 [ACP 文档](acp-probe.md)。

## 尚未满足的 M0 门

1. 两种真实运行时共用任务契约，完成预登记样例；不能使用同一运行时换模型或协议替身代替。
2. Magpie 与至少两个固定模型的工具、流式、视觉、错误及取消实验。
3. 持久控制流的顺序、并行、条件、有限循环、动态子任务与人工／外部事件等待；等待期间重启恢复。
4. 动作启动前后及回执丢失的故障注入，未知副作用的核实流程。
5. 数据库原子资源租约、过期代次拒绝、旧进程停止确认与取消竞争。
6. MCP／ACP／AG-UI 需要的具体子集实验及正式兼容矩阵。

下一步可以继续做不依赖模型凭据的持久工作流与故障实验；真实模型和外部 Agent 在专用测试连接准备后再执行。
