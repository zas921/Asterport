# M0 最小运行契约

`packages/runtime-core/src/lifecycle.ts` 将蓝图第 9.6 节的最小运行接口落实为框架无关类型。现有 `contracts.ts` 和 `admission.ts` 继续负责部署能力与准入，不依赖具体 SDK、UI、模型或设备。

## 接口与身份

`AgentRuntimeAdapter` 提供 `describe`、`start`、`inspect`、`events`、`cancel`；补充输入、工具请求处理及原生恢复为可选能力。`start` 返回本地 `runId`，外部运行与会话引用可稍后补入。任务输入、授权、预算和 schema 使用引用传递，不将任意字符串当作执行授权。

平台工作流的每个 Agent 步骤需要自己的子 Task／Run。`completed` 只表示运行时返回候选结果，不表示平台任务已验收。

## 进程内原型工具

`LocalRunJournal` 用于 M0 适配器实验，提供同进程内派发去重、快照、顺序事件和取消意图。相同 `runId`、幂等键与完整输入返回原句柄，冲突拒绝。它不启动运行时、不执行工具，也不是持久队列。

- `register(spec)`：登记并返回 `{ created, handle }`。只有 `created=true` 才能启动新的执行。
- `updateHandle`：补入不可替换的外部运行／会话引用。
- `transition`：更新观察状态并发送状态事件。
- `emit`：发送文本、工具、产物、用量等非状态事件。
- `requestCancellation`：记录取消意图，不改变运行状态或停止证据。
- `events(handle, afterCursor?)`：读取当前进程日志；终态关闭流。
- `closeEvents`：观察中断后结束当前流，允许快照保持 `unknown`。
- `requireAdditionalInput`：拒绝不支持追加输入、已取消意图或非活动状态的调用。

`cancelled` 必须有 `stopConfirmed=true`；`completed` 或 `failed` 可以保留 `stopConfirmed=false`。对子进程的退出观察不能自动等同于所有外部副作用停止。终态和已关闭的流不能在此工具中重新打开；后续持久化对账需要独立设计。

## 验证边界

测试覆盖重复派发冲突、外部引用关联、取消竞争、流式唤醒、结束状态、非法游标、输出隔离和追加输入拒绝。原型日志只在当前进程生存期内有效，游标不承诺跨重启可用，内存日志也没有生产环境的容量与保留策略。不能据此将部署能力 `eventReplay` 标记为已验证的持久回放。

M1 需要在外部派发前持久登记运行身份与意图，增加持久事件、容量控制、输入去重及对账。这里的本地测试不替代真实 Agent、模型、设备、协议或恢复验收。
