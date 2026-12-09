# ADR-0002：M0 运行时选型与最小验证路径

状态：**采用 Pi 作为首个托管原型；最终默认运行时与持久工作流实现仍待 M0 实验决定**。日期：2026-12-08。

本决策承接 [实施蓝图第 9、20 节](../blueprint.zh-CN.md) 和 [本地先行边界](0001-local-first.md)。目标是用成熟运行时验证 Asterport 的适配边界，不自研模型循环，也不把合成测试当成真实 Agent 任务验收。

## 1. 本轮决定

1. 首个托管原型使用 **Pi Agent Core 1.8.0**，通过公开 `Agent`、工具回调和事件 API 接入。模型传输使用同版本 **Pi AI**，先连接只监听本机回环地址的合成 OpenAI Chat Completions 端点。
2. 首个外部协议原型使用 **ACP TypeScript SDK 2.13.2**，先验证独立进程、协议初始化、会话、流式更新、权限请求和取消。合成 ACP 对端只是协议测试夹具，不能算第二个真实 Agent。
3. **LangGraph 1.7.7** 保留为持久控制流实验的优先候选；先用无模型的小图验证等待、恢复和重试边界，再决定是否承担指定范围内的内部工作流。
4. **Mastra 1.87.0** 保留为带 Agent、审批和持久能力的整体候选。当前先做文档和 API 比较，不同时引入三套完整运行框架。
5. 正式模型验证只使用为本项目明确配置的测试网关与凭据。原有 ChisaBot 或其他客户端的配置、登录状态和用户目录不作为隐式配置来源。

这是按适配复杂度与可观察性作出的首轮实施选择，不是性能、成功率或生产可靠性的排名。

## 2. 核验过的版本与来源

下表来自 2026-12-08 直接读取 npm 官方 registry 的发布元数据。版本应以项目锁文件固定；上游 `latest` 以后可能变化。

| 组件 | 本次核验版本 | 发布的 Node 要求 | 发布的许可证 | 用途 |
| --- | --- | --- | --- | --- |
| `@earendil-works/pi-agent-core` | 1.8.0 | `>=22.19.0` | MIT | 首个托管 Agent 原型 |
| `@earendil-works/pi-ai` | 1.8.0 | `>=22.19.0` | MIT | 模型传输与流式事件 |
| `@mastra/core` | 1.87.0 | `>=22.13.0` | Apache-2.0 | 整体候选，尚未实测 |
| `@langchain/langgraph` | 1.7.7 | `>=18` | MIT | 持久控制流候选，尚未实测 |
| `@agentclientprotocol/sdk` | 2.13.2 | 该发布元数据未声明 | Apache-2.0 | ACP 适配与合成对端验证 |
| `@agentclientprotocol/codex-acp` | 2.13.0 | 该发布元数据未声明 | Apache-2.0 | 后续真实外部 Agent 候选 |
| `@google/gemini-cli` | 0.73.0 | `>=20` | Apache-2.0 | 后续真实外部 Agent 候选 |

当前项目的 Node 24.13 基线满足前三个框架发布的直接版本要求；这不替代安装、传递依赖和执行检查。许可证一栏是包元数据，不是已完成的全部依赖许可审计。

Pi 当前发布源为 `earendil-works/pi`。旧 `@mariozechner/pi-agent-core` 和 `@mariozechner/pi-ai` 的 `latest` 在本次核验为 0.73.1，不应混用旧版示例与 1.8.0 API。

ACP 官方 TypeScript 文档目前推荐 fluent `client()`／`agent()` API，旧连接类已被标记弃用。SDK 包版本不等于协议版本；实际初始化必须记录协商结果。真实 Codex ACP 候选使用新的 `@agentclientprotocol/codex-acp`，旧 `@zed-industries/codex-acp` 项目已迁移。

来源：[Pi Agent 发布元数据](https://registry.npmjs.org/@earendil-works%2fpi-agent-core/1.8.0)、[Pi AI 发布元数据](https://registry.npmjs.org/@earendil-works%2fpi-ai/1.8.0)、[Mastra 发布元数据](https://registry.npmjs.org/@mastra%2fcore/1.87.0)、[LangGraph 发布元数据](https://registry.npmjs.org/@langchain%2flanggraph/1.7.7)、[ACP SDK 发布元数据](https://registry.npmjs.org/@agentclientprotocol%2fsdk/2.13.2)、[新 Codex ACP 发布元数据](https://registry.npmjs.org/@agentclientprotocol%2fcodex-acp/2.13.0)、[Gemini CLI 发布元数据](https://registry.npmjs.org/@google%2fgemini-cli/0.73.0)。

## 3. 候选比较

下表区分“上游提供的接口”与“Asterport 尚须验证的保障”。阅读官方文档不会自动获得部署能力准入资格。

| 比较项 | Pi Agent Core | Mastra | LangGraph |
| --- | --- | --- | --- |
| 抽象层 | 有状态 Agent 循环、工具与事件 | Agent、工具、工作流、记忆和服务能力 | 图状态、节点、边、检查点与恢复 |
| 自定义模型路径 | 自建 provider，显式 model `baseUrl`、认证与 API 实现 | 自定义模型／网关接口，需固定具体接入形态 | 模型独立；可由 `ChatOpenAI` 等节点使用自定义 `configuration.baseURL` |
| 工具控制 | schema 校验后调用 `beforeToolCall`；工具执行回调可进入平台桥 | `requireToolApproval`／`requireApproval`，显式批准或拒绝 | 在受控节点／工具包装层检查；图的 interrupt 可提供人工决策点 |
| 取消 | `abort()`，工具收到 signal；用 `waitForIdle()` 观察本地结算 | stream／generate 的 `abortSignal`；实际工具仍须响应取消 | Runnable signal 与节点协作；停止流不等于外部副作用停止 |
| 追加输入 | `steer()`、`followUp()` 队列；在确定的轮次边界消费 | Signals 提供 thread 输入机制 | 更新状态／恢复命令；具体并发交互需适配 |
| 原生恢复 | 核心可持有消息状态，但没有凭空获得持久任务恢复 | 持久 storage、暂停与恢复 API；配置影响检查点写入 | checkpointer、`interrupt()`、`Command`；恢复会重入节点 |
| 主要适配成本 | 平台负责持久状态、审批关联和恢复策略 | thread／run／workflow 与平台状态的归属需明确 | 图重放、节点副作用与平台 Operation 必须对齐 |
| 本轮判断 | 最适合先证明薄适配层与模型／工具边界 | 功能完整，但首个原型会同时引入更多概念 | 最适合单独检验持久控制流，不应被当成默认完整 Agent 循环 |

依据：[Pi 1.8.0 Agent README](https://github.com/earendil-works/pi/blob/v1.8.0/packages/agent/README.md)、[Pi 1.8.0 AI README](https://github.com/earendil-works/pi/blob/v1.8.0/packages/ai/README.md)、[Mastra Agent 文档](https://mastra.ai/docs/agents/overview)、[Mastra 人工参与](https://mastra.ai/docs/agents/human-in-the-loop)、[Mastra Signals](https://mastra.ai/docs/signals/overview)、[Mastra 自定义网关源码接口](https://github.com/mastra-ai/mastra/blob/main/packages/core/src/mastra/index.ts)、[Mastra 取消信号](https://mastra.ai/docs/server/custom-api-routes)、[LangGraph 概览](https://github.com/langchain-ai/docs/blob/main/src/oss/langgraph/overview.mdx)、[LangGraph interrupt](https://github.com/langchain-ai/docs/blob/main/src/oss/langgraph/interrupts.mdx)、[LangChain 模型接入](https://github.com/langchain-ai/docs/blob/main/src/oss/concepts/providers-and-models.mdx)。

## 4. 为什么从 Pi Core 开始

Pi Agent Core 的公开接口允许由宿主明确提供模型、工具、输入与事件接收器。相比直接启动完整 coding CLI，这更容易验证 Asterport 是否拥有模型出口、工具入口和状态观察的控制权，也避免把个人 profile、编码专用工具或客户端会话加载当成原型默认行为。

本轮只注册指定的本地 provider，不注册全部内置 provider；不加载 coding-agent harness、默认工具、扩展、技能或文件凭据存储。`createModels()` 默认使用内存凭据存储，但项目仍应显式注入本轮所需认证行为，避免测试受环境中的其他配置影响。

1.8.0 的可用公开入口如下，片段用于解释适配路径，完整可运行验证以项目脚本和测试为准：

```ts
import { Agent } from '@earendil-works/pi-agent-core';
import { createModels, createProvider } from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';

const models = createModels();
models.setProvider(createProvider({
  id: 'asterport-fixture',
  auth: { apiKey: { name: 'Local fixture', resolve: async () => ({ auth: {} }) } },
  models: [configuredFixtureModel],
  api: openAICompletionsApi(),
}));

const agent = new Agent({
  initialState: { model: configuredFixtureModel, systemPrompt, tools },
  streamFn: models.streamSimple.bind(models),
  toolExecution: 'sequential',
  beforeToolCall: async ({ toolCall, args }) => checkToolPolicy(toolCall, args),
});
agent.subscribe(async event => recordRuntimeEvent(event));
await agent.prompt(input);
```

`configuredFixtureModel` 显式带模型 ID、provider、`api: 'openai-completions'`、回环 `baseUrl`、输入模态、上下文限制与 token 上限。合成模型的零成本字段只能代表夹具不计费，不能迁移为真实模型的费用结论。

具体适配约束：

- `beforeToolCall` 在工具参数通过 schema 校验后执行。返回 `{ block: true, reason }` 阻止执行；批准后只由选定工具执行入口执行一次。
- `tool_execution_start` 发生在 preflight 检查之前，应理解为工具请求开始，不能当作副作用已开始或审批已通过的证据。
- `steer()` 在当前工具批次结束后按正常轮次边界消费；不能宣称调用立即打断正在执行的工具。
- `agent_end` 是最后一条循环事件，但 awaited 订阅器可能尚未结束。取消后需观察 `waitForIdle()` 和所管理动作的状态，再判断本地停止是否确认。
- `Agent.prompt()` 结束后仍检查最终消息中的 `error`／`aborted` 原因，不将 Promise 正常结算等同任务成功。
- 当前内存会话和事件记录不提供进程重启恢复保障。原生 checkpoint／resume 能力默认关闭，直到对应持久实验通过。

这些边界来自 [Pi 1.8.0 Agent API](https://github.com/earendil-works/pi/blob/v1.8.0/packages/agent/README.md) 和 [类型定义](https://github.com/earendil-works/pi/blob/v1.8.0/packages/agent/src/types.ts)。

## 5. 外部 Agent 路径

ACP 的协议原型先验证独立进程的标准输入输出通道与客户端生命周期，使用固定 SDK 版本的 fluent API。建立会话前必须初始化；只启用实际实现的客户端能力。权限请求和普通文本更新分别处理，不能用 Agent 文本表示审批。

真实候选包括 Gemini CLI 和新 Codex ACP 适配器。它们管理自己的模型配置、认证和工具能力，不能因为支持 ACP 就认定支持 Magpie、全部工具拦截或可靠原生恢复。新 Codex ACP 2.13.0 的发布依赖包含 `@openai/codex ^0.172.0` 和 ACP SDK `~2.12.0`；使用时还须固定实际解析版本并记录协议协商结果。

本轮不从用户既有 Codex 或 Gemini 会话中获取凭据。真实对端验证应使用隔离工作目录、明确配置和受控工具范围，并核对其模型流量确实经过所声明的网关。

依据：[ACP TypeScript 官方库](https://github.com/agentclientprotocol/agent-client-protocol/blob/main/docs/libraries/typescript.mdx)、[旧 Codex ACP 的迁移说明](https://github.com/zed-industries/codex-acp)、[新 Codex ACP](https://github.com/agentclientprotocol/codex-acp)、[Gemini CLI](https://github.com/google-gemini/gemini-cli)。

## 6. 最小原型的验证层次

| 层次 | 输入与对端 | 应验证什么 | 不能据此得出的结论 |
| --- | --- | --- | --- |
| 契约测试 | 人工构造 descriptor／requirements | 能力不足、格式错误、模型策略冲突时拒绝派单 | 真实运行时已兼容 |
| Pi SDK 集成 | 真正 Pi SDK＋本地合成 HTTP 模型服务 | 请求编码、SSE 解析、工具结果回送、schema 拒绝、错误与取消 | 真实模型能正确规划；Magpie 已验证 |
| ACP 集成 | 真正 ACP SDK＋独立合成对端进程 | 初始化、会话、事件、权限、取消、断线的适配语义 | 已有第二个真实 Agent |
| 真实托管运行时 | Pi＋授权测试 Magpie＋固定模型 | 工具交互、完整模型 ID、用量、流式、视觉和取消 | 全部外部 Agent 都能同等控制 |
| 真实外部运行时 | 固定版本 CLI／ACP Agent＋明确模型路径 | 生命周期、模型策略、权限边界与产物 | 原生续跑或跨 SDK 无损恢复自动成立 |
| 持久控制流 | 图／工作流＋持久存储＋故障注入 | 顺序、并行、条件、有限循环、动态子任务、等待与重启 | 外部副作用天然 exactly-once |

合成 HTTP 服务只提供固定的模型协议响应，不能实现另一套 Agent 决策循环。工具的准入、执行与继续调用仍由真正 Pi SDK 完成。

原型至少覆盖：

1. 文本流、一次工具调用、工具结果进入下一次模型请求与终态映射。
2. 错误参数拒绝，拒绝请求的工具没有执行；合法请求经指定入口执行一次。
3. 工具执行中请求取消，验证新动作不再启动并等待已管理执行结算。
4. 追加输入的实际消费边界；不支持的 pause／resume 明确拒绝。
5. ACP 权限批准与拒绝、进程退出、协议错误和取消回应，分别映射为可解释状态。
6. 所有合成证据明确标记 synthetic，不自动使真实部署 `modelGateway` 变为 `verified`。

## 7. 完成 M0 仍需的证据

Pi 与 ACP 合成原型通过之后，M0 仍然开放。依据蓝图第 20.1 节，至少还需要：

- 用相同任务集验证一种托管运行时与一种独立外部运行时，记录版本、工具、限制和产物。
- 通过测试 Magpie 使用两个固定模型，各进行不少于 50 轮工具交互；合法样本完成，非法或不完整参数零执行；记录流式、图像、取消与错误分类。
- 选择并实测持久控制流实现，验证等待期间进程重启、并行汇合、分支、循环和动态子任务。
- 注入执行前后与回执丢失故障，验证未知非幂等动作先核实，租约过期与取消不会导致两个有效执行者。
- 记录所需 MCP、ACP 与 AG-UI 子集的测试结果。真实 ACP 未完成时可按蓝图选择原生 CLI，但不得宣称 ACP 正式兼容。

真实模型验证需要明确的网关地址、专用测试凭据、两个完整模型 ID、费用／token 与时长上限，以及可运行的外部 Agent 配置。缺少这些条件时完成其余本地实验，保留真实验证为未执行，而不是借用现有项目配置。

## 8. 持久编排决策门

LangGraph 和 Mastra 的持久化能力都需要验证与平台状态的事务边界。图／工作流内的重试必须有唯一执行权威，平台不能同时重新派发同一个 Operation。

LangGraph 的 `interrupt()` 依赖 checkpointer 与 `thread_id`，通过 `Command` 恢复；恢复会从节点开头重入，因此暂停前的副作用必须幂等或移到独立、可核实的节点。内存 checkpointer 只能验证 API 行为，不能证明进程重启恢复。

Mastra 的暂停／审批恢复需要持久 storage；durable agent 的运行中检查点写入还受恢复配置影响。采用之前必须证明平台 Task／Run、Mastra run 和恢复所有权的映射，且不能让运行时自动恢复绕过平台取消意图或资源租约。

通过实验后补充本 ADR：选择一个默认组合，记录另一个候选没有采用的具体原因和替代成本。未通过前不在 README 宣称最终默认运行时已冻结。

依据：[LangGraph 图与重入边界](https://github.com/langchain-ai/docs/blob/main/src/oss/langgraph/graph-api.mdx)、[LangGraph 检查点耐久性](https://github.com/langchain-ai/docs/blob/main/src/oss/langgraph/checkpointers.mdx)、[Mastra 持久 Agent](https://github.com/mastra-ai/mastra/blob/main/docs/src/content/en/docs/harness/durable-agents.mdx)。
