# RigPilot · Changelog

[中文](#中文) · [English](#english) · [入门教程](docs/getting-started.zh-CN.md) · [Quick start](docs/getting-started.md)

## 中文

### 2026-12-25 · 控制端 0.8.92、Agent 0.9.7、适配脚本 1.1.0

- **飞行表和软件库**　SRBMiner、Pearl Miner 与 XMRig 的适配脚本独立管理，可跨兼容版本和平台复用。先选软件及版本，再按可用算法选择一项。GitHub 正式版显示“官方”，预发布和本地上传包显示“测试”。同号不同来源分别保存。修复快速重开编辑器时来源或版本被重置的问题。
- **矿工统计**　兼容经核验的 SRBMiner 主进程或子进程提供统计。校正 Pearl Miner 日志时间精度，避免漏掉与采样时刻相同的首帧。切表时继续阻止启动身份不明确的重复进程。
- **升级与恢复**　Bootstrap v2 分开计时程序启动和心跳确认。核对新程序身份后，需要同一进程完成两次认证心跳。控制端在升级各阶段复核资格，失败时按原运行状态恢复。普通在线更新保留固定组件。
- **GPU 设置**　新增 OC 模板、应用前预览、延迟正偏移、负载检查、限额保护和温控选项。桌面和手机统一从单卡 OC 设置查看运行记录。
- **设备与总览**　表格与移动卡片显示正在使用的飞行表名称。PEARL 估算新增净 USD，保留净 PRL 与净 CNY。估算不包含电费。

更新到本批适配脚本前，先准备好支持新能力的 Agent。已有设备请按[升级清单](docs/getting-started.zh-CN.md#升级已有设备)核实固定组件。首次使用可参考[脚本飞行表教程](docs/flight-sheets.zh-CN.md)。

### 2026-12-18

#### 控制端 0.8.80

- **总览**新增 Gate 现货行情，可更换交易对，查看最新成交价、买一和卖一。PEARL 估算按工作量归属人汇总算力，结合 PearlFortune 产出和费率、Gate 行情及汇率，分周期展示 PRL 手续费、净收益和折算人民币。实际结算以矿池为准。
- **设备**的桌面和移动视图默认遮盖地址。列表和详情各有一个显隐开关。资源趋势、实时矿工日志、运行日志、飞行表编辑和版本管理界面也有调整。
- **工作量**默认从上次保存的结算时间开始统计，便于核对连续账期。
- **登录**独立加载登录所需的页面和资源。退出后，控制端撤销对应会话。
- **任务回执**在心跳暂时缺少飞行表信息时保留重启任务的关联，减少任务已完成却反复返回冲突的情况。

#### Agent 0.8.70 与 RigPilotOS 0.2.16

- Windows 和 Linux Agent 能在 SRBMiner 自行重启后重新核验进程并恢复算力上报。无法确认身份时不会接管无关进程。
- 使用自行配置的可信列表时，首次注册可选择响应最快的可用入口，运行中连接失败可尝试备用入口。控制端支持设备侧按需测速、单台或批量切换。详见[可选连接设置](docs/getting-started.zh-CN.md#可选连接设置)。
- 更新 Windows 注册应用、Linux 安装脚本和有线启动的 Ubuntu 镜像配方。发布内容仅含源码和构建说明，已有设备需单独升级。

## English

### 2026-12-25 · Controller 0.8.92, Agent 0.9.7 and adapter scripts 1.1.0

- **Flight sheets and packages.** Reuse SRBMiner, Pearl Miner and XMRig adapters across compatible releases and platforms. Choose one algorithm per script-based sheet. Stable GitHub assets are marked 官方. Prereleases and uploads are marked 测试. The editor keeps builds with identical version numbers separate and preserves the selection when reopened quickly.
- **Miner statistics.** Read SRBMiner statistics from a verified parent or child process. Compare timestamps at nanosecond precision so a Pearl Miner log entry written at the sampling instant is retained. Flight sheet changes still block an ambiguous duplicate process.
- **Updates and recovery.** Bootstrap v2 separates launch and confirmation deadlines. Two authenticated heartbeats must come from the same verified replacement process. The controller rechecks eligibility as an update progresses. Recovery respects the previous running state. Routine online updates preserve the installed launcher and updater.
- **GPU settings.** Preview OC templates, defer positive offsets, wait for load and opt into power-limit recovery or fan control. Open the per-card settings to see the history on desktop or mobile.
- **Monitoring.** Device tables and mobile cards show the assigned flight sheet. PEARL estimates include net USD alongside net PRL and CNY, before electricity costs.

Verify that the target Agent supports the new script revision before applying it. See the [upgrade checklist](docs/getting-started.md#upgrade-an-existing-installation) and the [flight sheet tutorial](docs/flight-sheets.md).

### 2026-12-18

#### Controller 0.8.80

- **Overview** shows the last price, best bid and best ask for a selectable Gate spot pair. The PEARL calculator groups reported hashrate by workload owner. It combines PearlFortune yields and fees with Gate prices and exchange rates to estimate fees, net PRL and the CNY equivalent by period. Actual pool payouts may differ.
- **Devices** hides addresses by default on desktop and mobile, with one visibility toggle per view. Resource charts, live miner output, activity logs, flight sheet editing and release management have new layouts.
- **Workload** starts the next reporting interval at the saved settlement time.
- **Sign-in** loads its own page and assets. Signing out revokes the corresponding session.
- **Task results** keep the flight sheet associated with a restart when a heartbeat temporarily omits it. This prevents repeated conflicts after a successful restart.

#### Agent 0.8.70 and RigPilotOS 0.2.16

- On Windows and Linux, the Agent can verify a replacement SRBMiner process and resume reporting hashrate after a self-restart. It leaves unrelated processes alone.
- With a privately configured trust list, enrollment can select the fastest available connection and the running Agent can retry another connection after a failure. Operators can request a device-side latency check or switch one or several devices. See [optional connection settings](docs/getting-started.md#optional-connection-settings).
- Updated the Windows registration app, Linux installation scripts and wired Ubuntu image recipe. This source update includes build instructions. Existing devices require a separate upgrade.
