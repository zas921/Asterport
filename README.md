# Asterport · 星泊

**开源的通用 Agent 运行与协作平台。**

连接不同 Agent，编排任务，跨设备执行。

*Many agents. One shared mission.*

[公开仓库](https://github.com/zas921/Asterport) · 开源发布分支：`opensource`

项目在私有开发仓库的 `main` 上持续开发，公开仓库只接收已经整理的独立批次。发布方式见 [分批开源说明](docs/release-policy.zh-CN.md)。

Asterport 面向自托管用户，目标是通过统一任务体系连接不同 Agent、工具和设备，支持编程、研究、办公、数据处理及跨设备自动化。

## 当前状态

项目处于 **M0 本地技术验证阶段，源码已公开，尚无产品发布版本**。已实现运行时契约与能力准入、Pi 托管 SDK 适配器和 ACP 外部协议适配器；本地验证使用合成 HTTP 模型和独立测试子进程。真实模型与真实外部 Agent、持久任务编排、产品界面和设备执行尚待验收或实现。

正式品牌、目录与本地私有包已统一为 Asterport／`asterport`／`@asterport/*`。当前没有公开安装包或产品 CLI。

## 文档

- [完整项目定义与品牌规范](docs/asterport.zh-CN.md)：名称、定位、完整目标、架构概览、路线图与中英文介绍文案。
- [实施蓝图](docs/blueprint.zh-CN.md)：通用运行时、MCP／ACP／A2A／AG-UI、任务编排和详细验收。
- [ADR-0001：本地先行](docs/adr/0001-local-first.md)：当前工程范围与环境边界。
- [M0 本地原型与验证](docs/m0/README.md)：安装、复现、报告与尚未通过的门。
- [ADR-0002：运行时选型](docs/adr/0002-runtime-selection.md)：Pi、ACP、LangGraph 与 Mastra 的边界及版本依据。
- [迁移资产清单](docs/migration/asset-inventory.md)：现有项目可复用经验与来源要求。

## 安装与本地验证

使用 Node.js `>=24.13.0 <25` 与 pnpm `10.28.2`，在本目录运行：

```powershell
pnpm install --frozen-lockfile --ignore-scripts
node scripts/verify-m0.mjs
```

命令执行预检、核心类型检查、测试和两个原型探针，并生成 [本地验证报告](docs/m0/reports/local-verification.json)。pnpm 启动器不可用时的本地引导命令见 M0 文档。所有本轮网络请求仅使用合成回环端点；测试结果不代表真实模型或外部 Agent 已兼容。

## 交付路线

| 阶段 | 范围 |
| --- | --- |
| M0–M1 | 运行时实验、共同契约与持久任务内核 |
| M2／公开 alpha | Web＋Windows、两种运行时、编程与非编程任务 |
| M3／v0.1 | 核心加固、基础浏览器、协议子集、可复现安装与恢复 |
| M4／v0.2 | Android、完整浏览器、A2A 客户端 |
| M5／v0.3 | 微信、三端同步、A2A 服务端 |
| M6／v0.4 | 完整目标及 Unity／Godot 游戏开发验收 |

版本按验收门推进。iOS 和更多生态接入列入 v1.x 候选路线。

## 来源与许可

项目采用独立品牌，并从现有 ChisaBot 项目中选择性提取工程经验。代码复用须保留原始来源与许可。原创代码的目标许可证为 MIT，正式 LICENSE 与版权所有者信息尚待确定。
