<p align="center"><img src="server/static/favicon.svg" width="62" height="62" alt=""></p>

<h1 align="center">RigPilot</h1>

<p align="center"><strong>面向 Windows 和 Ubuntu 矿机的自托管监控与管理平台</strong></p>
<p align="center">
  <a href="README.md">English</a> ·
  <a href="docs/getting-started.zh-CN.md">快速入门</a> ·
  <a href="docs/flight-sheets.zh-CN.md">飞行表实操</a> ·
  <a href="CHANGELOG.md#中文">更新记录</a>
</p>

用 RigPilot 在自己的服务器上管理 Windows 和 Ubuntu 设备。先保存飞行表，核对兼容的设备，再逐卡确认实际运行效果。发现全场算力下降时，先从总览找到异常时段，再打开单台设备，对照每张卡的功耗、温度和矿工上报的份额。控制端由你自行部署，每台机器上的 Agent 主动连接控制端。

![总览，显示全场算力曲线、行情和收益估算](docs/overview.png)

*截图使用合成数据。读数和设置仅用于演示界面。*

## 从第一台设备开始

在同一台电脑上准备 Docker Compose v2 和 Python 3.12，即可体验登录、注册和心跳上报。首次体验无需独立显卡、钱包或矿工软件。

```sh
git clone https://github.com/ok-bunny/RigPilot.git
cd RigPilot
```

1. 复制 [`.env.example`](.env.example) 为 `.env`，在首次启动前设置独立的管理员密码 `RIGPILOT_ADMIN_PASSWORD`。
2. 运行 `docker compose up -d --build`，打开[本机控制台](http://127.0.0.1:8080/) 并登录。
3. 按 [Ubuntu 和 Windows 接入教程](docs/getting-started.zh-CN.md) 用试运行模式注册设备。在 **设备** 页面确认最近一次心跳时间。

## 选择矿工、版本和算法

一份**飞行表**记录矿工软件、算法、收款地址和矿池。可以直接在编辑器选择 GitHub 发行版本，也可以绑定自己上传的原包。控制端会核对软件包的来源和文件摘要。即使版本号相同，本地包和 GitHub 发行包也能分别选择，编辑时保留原来源。

![飞行表编辑器，显示 GitHub 版本、算法、钱包和平台兼容性](docs/script-editor.png)

| 适配脚本 | 算法示例 | 选择时要注意 |
| --- | --- | --- |
| [SRBMiner-MULTI](scripts/miner-scripts/srbminer/) | PearlHash、KawPow、RandomX | CPU 与 GPU 选项随算法变化 |
| [Pearl Miner](scripts/miner-scripts/pearlminer/) | PearlHash、Quantus、Proxima、Tenrai | 不同版本支持的算法和矿池协议有差异 |
| [XMRig](scripts/miner-scripts/xmrig/) | `rx/0`、`rx/wow`、`rx/arq` | 选择匹配的币种和 CPU 参数 |
| [OneZeroMiner](scripts/miner-scripts/onezerominer/) | PearlHash、QHash、Quantus 等 6 种 | 1.8.9 单挖。上传原包并绑定，PEARL 使用 Stratum 矿池 |

**官方**表示 GitHub 正式发行版，**测试**包括官方预发布版以及本地上传、自编译的版本。同一套脚本可复用到多个兼容版本。选择 SRBMiner 主挖时，还可以配置同进程双算法或独立第二矿工。

[跟着示例打包脚本、创建飞行表并验证一台设备 →](docs/flight-sheets.zh-CN.md)

## 从设备列表查到单张显卡

| 设备列表 | 单机详情 | 单卡设置 |
| :---: | :---: | :---: |
| [![手机设备卡片显示飞行表名称](docs/mobile-fleet.png)](docs/mobile-fleet.png) | [![设备详情中的 24 小时算力曲线](docs/mobile-rig.png)](docs/mobile-rig.png) | [![单卡 OC 设置和改动预览](docs/mobile-oc.png)](docs/mobile-oc.png) |
| 分清设备空闲和心跳中断。 | 对照 24 小时曲线和逐卡读数。 | 应用模板或单卡参数前，先预览改动。 |

- **显卡监控**　在[桌面显卡页](docs/rig-details.png)对照算力、温度、功耗和风扇转速。功耗统计只包含已上报读数的显卡。
- **NVIDIA 调节**　在 **OC 设置 → 运行记录** 查看目标功耗上限、驱动上限、执行上限和实际功耗。可按需开启延迟偏移和自动温控等策略，实际能力取决于硬件、驱动与本机权限。
- **工作量**　从已保存的结算时间开始，[按设备或归属人核对工作量](docs/workload.png)和估算的分配金额。PEARL 计算器列出手续费、净 PRL 及折算的美元和人民币，实际结算以矿池为准。

## 这次更新

- **飞行表**　[设置 Worker 和命令行参数](docs/flight-sheets.zh-CN.md)。点选常用选项即可插入示例值。切换钱包后，已保存矿池按当前币种刷新。
- **OneZeroMiner**　[打包脚本](scripts/MINER-ADAPTERS.md)，绑定对应平台的 1.8.9 原包。可在同一套脚本中选择六种算法之一。
- **显卡换槽**　[核对 OC 状态](docs/getting-started.zh-CN.md)。用硬件 UUID 匹配显卡，核实执行上限和持续读数后再判断是否恢复。

## 组件与升级

| 组件 | 仓库内容 |
| --- | --- |
| [控制端 0.9.5](server/__init__.py) | FastAPI、SQLite 和网页界面。[Compose](docker-compose.yml) 默认仅监听本机回环地址，数据保存在命名卷中。 |
| [Agent 0.9.15](agent/README.md) | 设备注册、遥测上报和受管操作。参阅 [Windows 打包说明](deploy/windows/README-Windows.md) 和 [Linux 打包说明](deploy/linux/README.md)。 |
| [Bootstrap v2](deploy/BOOTSTRAP-V2.md) | 启动器、更新器及本地维护工具。新版进程连续完成两次认证心跳后才确认更新成功。 |
| [适配脚本](scripts/MINER-ADAPTERS.md) | SRBMiner、Pearl Miner 与 XMRig 使用 1.1.0。OneZeroMiner 使用 1.0.0，填写自定义参数需要 Agent 0.9.14 或更新版本。 |
| [RigPilotOS 0.2.20](deploy/appliance/README.md) | 可选的 Ubuntu 24.04 amd64 有线启动镜像配方。构建前需自行准备输入文件。 |

已有设备请先阅读[升级检查清单](docs/getting-started.zh-CN.md#升级已有设备)。本仓库提供源码和构建说明。请自行准备部署配置及矿工原包，将私人配置、凭据、设备身份文件和钱包恢复材料留在仓库之外。
