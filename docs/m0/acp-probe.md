# M0：ACP 外部运行时原型

## 范围与证据等级

`@asterport/runtime-acp` 使用 **`@agentclientprotocol/sdk` 2.13.2** 的默认入口，即稳定 **ACP v1**，通过独立进程的标准输入／输出通信。本原型没有自建模型循环，也没有使用 SDK 的实验性 v2 或 unstable 入口。

当前交付是可执行的协议适配原型与子进程测试替身。测试替身没有模型、文件操作或真实工具，不能证明某个真实 Agent 已兼容、Magpie 模型路径已通过、持久恢复已实现，或 M0 已完成。

## 接入的公共接口

实现共享的 `AgentRuntimeAdapter` 基本方法：

- `describe()`：返回保守的、尚未经过真实部署验收的能力描述。
- `start(spec)`：先登记本地 `runId` 和幂等身份，再后台启动一个独立进程；调用者立即取得可查询句柄。
- `inspect(handle)`：按本地运行 ID 查询；远端会话建立后补充 `runtimeSessionRef`。
- `events(handle, afterCursor?)`：提供本进程内事件流；仅有内存游标，不承诺重启后回放。
- `cancel(handle, requestId)`：先记录取消意图，再发送 `session/cancel`；发送成功不等于停止。

另外提供 `settle(handle)` 与脱敏 `diagnostics(handle)`，用于本地探针和测试，不属于平台公共契约。

输入为字符串或 `{ "prompt": "…" }`。单次运行对应一个会话和一个 prompt，不在不确定结果上自动重放。重复调用同一运行及相同 spec 只返回原记录，冲突 spec 拒绝。幂等记录使用共享 `LocalRunJournal`，**不耐进程重启**。

## 协议流程

1. 使用明确的绝对可执行文件路径、参数数组和工作目录启动进程；`shell: false`，Windows 后台窗口隐藏。
2. `initialize` 声明 ACP v1；拒绝返回其他协议版本的对端。客户端不声明文件读写或终端能力。
3. `session/new` 创建会话，不注入 MCP 服务；保存远端会话 ID。
4. `session/prompt` 提交文本；将 `agent_message_chunk` 文本转成 `text_delta`。
5. `session/request_permission` 始终拒绝：优先选择 `reject_once`，没有拒绝选项时返回 `cancelled`。该策略是最小拒绝桥，不是审批界面。
6. 已发生的工具通知仅作为观察结果，不会被再次执行。会话 ID 不匹配时关闭连接。
7. `end_turn` 产生候选结果；`refusal`、长度／回合限制等不能写成任务完成。任务验收属于平台后续职责。
8. 最终关闭本次连接并停止所拥有的主进程。普通外部进程的 `stopConfirmed` 仍保持 `false`，因为主 PID 退出不能证明其派生进程或外部副作用已经停止。

外部进程取消、协议中断和超时如不能证明结果，则进入 `unknown`，保留原本地运行，停止自动重试。仅明确无任何外部副作用的仓库测试替身可使用内部 `sideEffectFreeFixture` 选项确认其退出；外部探针会强制关闭该选项。

取消与完成竞争时保留两份事实：已收到 `end_turn` 就保存 `completed` 和候选结果，同时保留 `cancellationRequested: true`；不能用取消意图覆盖已经收到的完成证据。

本次 M0 探针在无法继续观察时关闭 `unknown` 的内存事件流，之后只能读取已知快照，没有实现再次连接或对账推进状态。它不能替代 M1 的持久化恢复与核实机制。

## 运行

在项目根目录安装锁定依赖后执行：

```powershell
node --test tests/runtime-acp.test.mjs
node scripts/probe-acp.mjs --fixture
```

真实 Agent 的配置文件使用以下结构；路径必须替换为实际、经审查的绝对路径：

```json
{
  "command": "D:/Tools/node.exe",
  "args": ["D:/Tools/acp-agent/entry.mjs"],
  "cwd": "D:/AsterportTest/workspace",
  "env": {},
  "timeoutMs": 15000,
  "prompt": "Reply with a brief text acknowledgment. Do not invoke tools."
}
```

以下命令只检查配置，不启动 Agent：

```powershell
node scripts/probe-acp.mjs --config D:/AsterportTest/acp-probe.json
```

配置中的可执行文件、参数、专用工作区与认证方式核实后，再加 `--execute` 执行一次。配置应保存在本地忽略目录；不要把认证信息提交到仓库。原型不会读取 `.env`、旧项目配置或用户的登录文件，也不会自动继承模型密钥和用户主目录环境变量。被启动的程序仍可能自行寻找配置，因此真实探针需要使用专用测试身份、明确的无既有配置模式或经过验证的隔离环境。

## 输出和限制

报告只包含固定错误码、事件类型计数、会话是否建立、协议版本、进程退出与取消发送标志，不打印命令、路径、环境变量值、prompt、模型正文或原始 stderr。原始 stderr 被排空并计数，以免管道堵塞。

当前限制如下：

| 能力 | 当前状态 |
| --- | --- |
| ACP stable v1 stdio | 实现初始化、新会话、单次文本 prompt、文本流与拒绝权限 |
| 真实 Agent 兼容 | 待以具体 Agent、版本和启动参数验收 |
| Magpie | 未验证；能力声明为 `modelGateway: unsupported` |
| 工具拦截 | 仅能拒绝对端上报的权限请求，标记 `partial` |
| 原生追加输入、暂停、检查点和恢复 | 未声明支持 |
| 认证和登录 | 无自动认证；需要真实部署单独配置和验收 |
| 操作系统隔离 | 无；工作目录不是沙箱 |
| 取消 | `request_only`，普通外部 Agent 无强制完整停止保证 |
| 持久事件与派发意图 | 未实现，属于 M1 |
| 用量与成本 | 未验证，标记 `unknown` |

`describe()` 返回 `deploymentApproved: false`，避免把协议测试替身结果作为真实调度准入证明。真实部署须通过单独的能力登记与准入流程。

## 公开依据

- [官方 TypeScript SDK](https://github.com/agentclientprotocol/typescript-sdk)：2.x `client()`、`onRequest()`、`onNotification()` 和连接上下文 API；旧 `ClientSideConnection` 已移除。
- [官方 SDK 包](https://www.npmjs.com/package/@agentclientprotocol/sdk)：本项目精确固定 2.13.2，运行时接口以安装包内的类型声明为核验依据。
- [ACP v1 初始化](https://agentclientprotocol.com/protocol/v1/initialization)：协议与能力协商。
- [ACP v1 Prompt turn](https://agentclientprotocol.com/protocol/v1/prompt-turn)：输入、更新、权限交互与取消。

本原型采用公共接口重新实现平台适配层；依赖 SDK 的 Apache-2.0 许可随依赖记录保留。
