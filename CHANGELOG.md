# RigPilot · 2026-12-18

[中文](#中文) · [English](#english) · [入门教程](docs/getting-started.zh-CN.md) · [Quick start](docs/getting-started.md)

## 中文

### 控制端 0.8.80

- **总览**新增 Gate 现货行情，可更换交易对，查看最新成交价、买一和卖一。PEARL 估算按工作量归属人汇总算力，结合 PearlFortune 产出和费率、Gate 行情及汇率，分周期展示 PRL 手续费、净收益和折算人民币。实际结算以矿池为准。
- **设备**的桌面和移动视图默认遮盖地址。列表和详情各有一个显隐开关。资源趋势、实时矿工日志、运行日志、飞行表编辑和版本管理界面也有调整。
- **工作量**默认从上次保存的结算时间开始统计，便于核对连续账期。
- **登录**独立加载登录所需的页面和资源。退出后，控制端撤销对应会话。
- **任务回执**在心跳暂时缺少飞行表信息时保留重启任务的关联，减少任务已完成却反复返回冲突的情况。

### Agent 0.8.70 与 RigPilotOS 0.2.16

- Windows 和 Linux Agent 能在 SRBMiner 自行重启后重新核验进程并恢复算力上报。无法确认身份时不会接管无关进程。
- 使用自行配置的可信列表时，首次注册可选择响应最快的可用入口，运行中连接失败可尝试备用入口。控制端支持设备侧按需测速、单台或批量切换。详见[可选连接设置](docs/getting-started.zh-CN.md#可选连接设置)。
- 更新 Windows 注册应用、Linux 安装脚本和有线启动的 Ubuntu 镜像配方。发布内容仅含源码和构建说明，已有设备需单独升级。

## English

### Controller 0.8.80

- **Overview** shows the last price, best bid and best ask for a selectable Gate spot pair. The PEARL calculator groups reported hashrate by workload owner. It combines PearlFortune yields and fees with Gate prices and exchange rates to estimate fees, net PRL and the CNY equivalent by period. Actual pool payouts may differ.
- **Devices** hides addresses by default on desktop and mobile, with one visibility toggle per view. Resource charts, live miner output, activity logs, flight sheet editing and release management have new layouts.
- **Workload** starts the next reporting interval at the saved settlement time.
- **Sign-in** loads its own page and assets. Signing out revokes the corresponding session.
- **Task results** keep the flight sheet associated with a restart when a heartbeat temporarily omits it. This prevents repeated conflicts after a successful restart.

### Agent 0.8.70 and RigPilotOS 0.2.16

- On Windows and Linux, the Agent can verify a replacement SRBMiner process and resume reporting hashrate after a self-restart. It leaves unrelated processes alone.
- With a privately configured trust list, enrollment can select the fastest available connection and the running Agent can retry another connection after a failure. Operators can request a device-side latency check or switch one or several devices. See [optional connection settings](docs/getting-started.md#optional-connection-settings).
- Updated the Windows registration app, Linux installation scripts and wired Ubuntu image recipe. This source update includes build instructions. Existing devices require a separate upgrade.
