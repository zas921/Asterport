# ChisaBot 迁移资产清单

本清单用于隔离的本地 M0 准备，遵守 `AGENTS.md` 和 `docs/adr/0001-local-first.md`。依据是既有源码的静态检查与既有测试定义；本轮未复制运行代码、执行既有测试、访问生产环境或验证真实设备。本文件中的“复用”表示候选策略，不表示已完成迁入或验收。

路径均相对既有 `../source` 根目录。基线脚本只对其中 15 个显式文件及新项目蓝图计算摘要，未列入基线的关联文件仍需在真正迁入时补记来源、依赖与许可。

## 一、复用候选

以下资产优先在审阅来源、依赖与测试后按边界提取。保留其有效机制，重新接入新运行时和设备协议；不得连同个人配置、数据库内容或浏览器 profile 搬入。

| 资产与路径 | 已有价值／已知限制 | 迁入前必须运行的契约测试 | 依赖与许可检查 | 阶段 |
| --- | --- | --- | --- | --- |
| Windows 文件与进程工具：`pc/src/agent/code-ops.js`，入口 `pc/src/agent/core.js` | 已有检索、分段读取、补丁、Git、后台进程与远程调用能力；权限和连接生命周期仍属于旧节点协议，不能整文件无差别迁入 | 补丁前置内容不符时拒绝；路径别名与父子目录越界；空格／中文路径；取消后不新开进程；PID 复用不误杀；结果丢失可查询 | Node 内建模块、Git、外部命令及旧配置类型逐项登记；核对文件头与根 MIT／CopilotKit 归属 | M0 登记，M2 提取和真实 Windows 验收 |
| 浏览器接管屏障：`agent-computer/src/control.ts` | 已有先关闭自动动作入口、再等待在途动作退出的接管顺序；应与新 Wait／Operation 及租约对应 | 请求接管与动作启动竞争；drain 超时不宣称已交权；重复接管幂等；恢复后重新观察；取消在接管期间仍有效 | 排查 barrier、持久化函数与旧事件类型依赖；核对 MIT 归属及各关联文件来源 | M3 基础浏览器 |
| 浏览器持久状态：`agent-computer/src/profiles.ts`，`agent-computer/src/session-cookies.ts` | 已有持久 Chromium profile 和 session cookie 恢复机制；profile 只隔离登录状态，不隔离进程内存或文件系统 | 浏览器／服务重启后指定测试登录状态恢复；不同账号隔离；共享账号资源互斥；未知表单提交不重放；使用全新测试 profile | 固定 Playwright／Chromium 版本；登记浏览器分发许可和配套模块；从不迁移现有 profile、cookie 或下载内容 | M3 只提取基础部分，M4 完整能力 |
| Android 控制服务：`android/app/src/main/java/cn/ayase/chisabot/phone/PhoneAccessibilityService.kt` | 已有动作日志、失联暂停、租约截止和本地停止；窗口截图明确要求 Android 14+，APK 可安装范围不等于完整控制范围 | 真机本地停止优先；锁屏和安全窗口拒绝；授权撤销；断线重连重观察；重复动作 ID；ADB 与无障碍共用前台锁 | 核对 Kotlin／Android 依赖、原生权限、API 级别和文件归属；不迁移原包签名、应用 ID 或用户授权 | M4 |
| 异常测试素材：`server/tests/devices-hub-resume.test.ts`，`server/tests/goal-recovery.integration.test.ts` | 已有断线续接和目标恢复场景；前者含模拟 store/socket，后者缺少 `TEST_DATABASE_URL` 时整组跳过 | 将场景映射到新合同；使用独立假节点和测试数据库；统计通过／失败／跳过；故障发生前后检查副作用次数 | 测试依赖 Bun 与旧 schema，场景可改写为当前 Node 测试；复制测试代码仍需保留原许可 | M0 选场景，M1–M3 分层执行 |

## 二、保持行为并重写

以下机制的业务语义有价值，但旧持久化、消息类型或框架耦合与新内核不同。先写独立合同，再选择性迁移实现细节。

| 资产与路径 | 要保留的行为／需要替换的部分 | 必须运行的契约测试 | 依赖与许可检查 | 阶段 |
| --- | --- | --- | --- | --- |
| 数据库工作队列：`server/src/work/queue.ts` | 保留数据库时间、租约持有者校验、原子完成并投递后续工作；替换旧 work kind、Bot／会话关联与表结构为 Task／Run／Step／Operation | 过期持有者不能续租或完成；两个 worker 只有一个有效 claim；完成与 outbox 原子性；数据库中断；时钟偏差；公平排队 | 旧 Drizzle schema、数据库 client、目标任务查询需解耦；核对关联文件和许可，不照搬整个服务端依赖 | M1 |
| 派单副作用检查点：`server/src/agents/handoff-checkpoint.ts`，关联 `server/src/agents/goal-tasks.ts` | 保留动作启动前持久标记、停止意图和未知结果先核实；将 thread/run/工具名称启发式改为显式 Operation、参数摘要、输入修订与动作类别 | 意图落盘前后／执行后回执前分别崩溃；重复 ID 参数冲突；未知非幂等结果不重放；旧结果不覆盖新目标；父子取消传播 | 与 ThreadInbox、旧表和原始 SQL 深度关联；复核来源及移植后的事务边界 | M1–M2 |
| 设备续接：`server/src/devices/hub.ts`，`pc/src/agent/core.js` | 保留短时断线查询原结果、能力撤销和紧急停止；pending/orphans/results 为内存 Map，不能作为进程重启后的可靠日志 | 节点和服务端分别重启；结果已执行但未确认；持久 commandId 去重；旧 token 拒绝；取消离线任务不提前释放资源 | 旧 WebSocket 消息、身份与审批类型需适配；依赖和许可按节点／服务端两侧分别登记 | M1 协议，M2 节点 |
| Windows 运行时与工作区：`pc/src/agent-runtime/index.js`，`pc/src/agent-runtime/sandbox.js` | 保留执行器探测、工作区准备、停止与回传语义；tasks/prepared/outbox 在内存，队列超过 2,000 条丢最旧消息；worktree 不带未跟踪文件 | 运行重启恢复；outbox 确认与重发；包含未跟踪文件、子模块和 LFS 的快照；用户同时编辑导致基线漂移；无能力时拒绝派单 | 旧外部 CLI 接口、Node 子进程和 Git 依赖需逐项登记；外部 Agent SDK／二进制许可单独核对 | M2 |
| 模型连接快照：`server/src/model-connection-context.ts` | 保留同一运行内模型与连接选择一致；当前类型直接引用旧 `copilot` 模块，需改为独立运行配置与模型策略 | 同时运行不串模型；配置更新不改变已启动 Run；`gateway_required` 路径验证；未知用量不记零；撤权即时阻止后续动作 | 核对类型依赖和 Magpie／协议 SDK 的实际版本及许可；不导入现有密钥或 provider 配置 | M0 原型，M2 真实路由 |
| 微信协议适配：`server/src/im/adapters/weixin.ts` | 保留绑定、媒体、会话映射的协议经验；当前游标为内存字段，需独立 inbox/outbox 和持久游标；不等同已适配腾讯插件宿主 | 重复收包、游标提交竞争、重启、切 Bot 后晚到回执、未知发送结果、context token 有效期 | 文件注释注明参考 LangBot（Apache-2.0）及其上游；逐文件核查实际复制与改写来源，再核对固定版腾讯实现许可，不能只套根 MIT | M5 |

## 三、停止沿用

停止沿用指不将下列实现方式作为新项目的基础，不要求修改或停用既有系统。

| 旧方式与路径 | 停止原因与替代边界 | 验证与许可处理 | 阶段 |
| --- | --- | --- | --- |
| 复制框架私有运行逻辑：`server/src/turns/run-turn.ts`，关联 `server/src/copilot.ts` | 文件声明依赖五个 `ɵ` 私有 API，并手写未导出协议类型；升级存在静默失配风险。改为成熟运行时公开 API 和 `AgentRuntimeAdapter`，不自研完整模型循环补缺 | 对默认及外部运行时运行同一套准入、流式、等待、取消、检查点、产物测试；源码仅作行为参考。若引用任何实现片段，仍登记原许可 | M0–M2 |
| 以全局进程内计数替代通用资源调度：`server/src/resource-admission.ts` | phone 布尔值和 heavy 计数适用于旧单 API 协调方式；不能替代数据库原子资源集合、fencing 和旧进程对账 | 同资源冲突、共享／独占、多个资源原子获取、重启、过期持有者、等待后重获租约；不照搬旧锁为并行的第二权威 | M1 |
| 将内存缓存视为恢复权威：`pc/src/agent-runtime/index.js`、`pc/src/agent/core.js`、`server/src/devices/hub.ts` | 保留缓存可优化性能，但不能依靠它证明已执行或未执行；权威改为持久日志与实际状态核实 | 重启清空缓存后仍能查询原结果；未知副作用不盲重放；至少一次投递不声称任意外部动作 exactly-once | M1–M2 |
| 直接复刻旧整套客户端：`pc/src/main.js`，`android/app/src/main/java/cn/ayase/chisabot/MainActivity.kt` | Electron 主进程直接创建节点／运行时；Android 为原生 Compose，不能称为已经共享 React UI。先稳定协议，桌面节点独立监管，Android 最小原生入口按阶段接入 | 关闭窗口与退出节点分别验收；节点进程存活可观察；新界面不得依赖旧全局会话状态。UI、图标及依赖许可单独核对 | M2–M4 |
| 复制整个安装／运维目录或依赖未提交覆盖层 | 项目根安装文件、运行 profile、个人配置和 `ops` 覆盖层不属于待导入源码资产；发布必须由新仓库提交、锁文件及构建配方重建 | 干净机器构建安装、产物来源、备份恢复；只登记需要的系统依赖，禁止迁入现有凭据、签名、截图和聊天数据 | M0 设边界，M3 发布验收 |

## 来源与许可记录要求

既有 `LICENSE` 为 MIT，包含 `Copyright (c) 2026 CopilotKit`。此事实不代表仓库内每个文件都只有同一种来源，也不等于新项目可去掉该声明。真正导入前按文件记录：来源仓库、相对路径、所参考提交与实际文件 SHA-256、文件头和上游许可、主要修改、关联依赖及版本、对应契约测试结果。第三方通知与完整许可材料随实际导入建立；本清单不是已完成的许可审查。

测试文件可作为场景来源，但未运行或跳过的测试不得写成通过。当前准备脚本和准入测试也不能证明两种真实 Agent 已兼容、全部 M0 退出条件已满足，或源码与生产部署一致。

## 获取本地只读参考基线

在新项目根目录运行：

```powershell
node scripts/capture-source-baseline.mjs
```

默认源目录为相对新项目根的 `../source`，与启动 shell 所处目录无关。另一个明确的源码根可通过 `--source-root ABSOLUTE_PATH` 指定；相对覆盖路径被拒绝，绝对路径本身不进入报告。

输出为 `docs/migration/source-baseline.json`。脚本只读固定 allowlist 的 15 个源码、许可、package 和关键测试文件，并摘要本项目的 `docs/blueprint.zh-CN.md`。报告包含实际文件 SHA-256、Git HEAD 和已跟踪变更条目数；Git 调用使用参数数组、禁用可选索引锁与 fsmonitor，执行 `rev-parse` 及 `status --porcelain --untracked-files=no -z`。状态路径只在内存中计数，既不保存也不打印；不读取配置值、凭据、聊天、profile 或生产环境。

此基线是有限范围、非原子的源码参考。Git 未跟踪文件不计入 dirty 数量；即使 HEAD 和数量前后一致，也可能有保持同样数量的并发修改。allowlist 中的文件即使未被 Git 跟踪仍会按实际字节计算摘要。Git 不可用或源目录并非仓库根时报告明确标记 unknown／incomplete，不以空值宣称干净；任一必需文件读取失败时保留旧报告并失败退出。

2026-12-08 命名确认说明：现有 `source-baseline.json` 保留了命名调整前蓝图 0.3 的历史摘要。当前 Asterport 蓝图 0.3.1 只更新名称与版本说明，摘要因此不同；旧报告不用于证明当前文档与捕获时一致。下一次实际源码迁移前重新捕获并核对基线。

**它不是全仓库备份、测试结果、生产版本冻结或源码／部署一致性证明。** 在真正提取模块前重新生成并核对所选文件，避免把 Git 提交号当作本地未提交改动的替代证据。
