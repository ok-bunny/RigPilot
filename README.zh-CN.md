<p align="center"><img src="server/static/favicon.svg" width="68" height="68" alt=""></p>

<h1 align="center">RigPilot</h1>

<p align="center"><strong>面向 Windows 和 Ubuntu 矿机的自托管监控与管理平台</strong></p>
<p align="center">
  <a href="README.md">English</a> ·
  <a href="docs/getting-started.zh-CN.md">中文入门教程</a> ·
  <a href="docs/getting-started.md">Quick start</a> ·
  <a href="CHANGELOG.md#中文">更新记录</a> ·
  <a href="agent/README.md">Agent 使用说明</a>
</p>

全场算力下降时，可以先从总览确定时间段，再打开单台设备，逐张核对显卡的算力、功耗和温度。RigPilot 的控制端由你自己部署，每台矿机上的 Agent 主动连接控制端。用电脑或手机打开同一个控制台，就能看出哪些设备在线、哪些正在挖矿，以及最近一次心跳的时间。

![总览，展示设备汇总、现货行情与算力趋势](docs/overview.png)

*截图使用模拟数据，部分界面来自早期版本。图中读数仅用于说明功能，不能作为性能基准或超频建议。*

## 12 月更新

SRBMiner 自行重启后，Agent 会核对新进程的身份，确认匹配后继续上报算力。总览新增 Gate 现货行情和按工作量归属人计算的 PEARL 收益估算。电脑和手机上的设备列表、详情页都可以用顶部的小眼睛统一显示或隐藏地址。

[查看本次更新](CHANGELOG.md#中文) · [配置备用连接](docs/getting-started.zh-CN.md#可选连接设置)

## 从第一台设备开始

可以在同一台电脑上运行控制端和 Agent，先验证心跳。准备 Git、Docker Compose v2 和 Python 3.12 即可。这个过程无需独立显卡、矿工软件、矿池或钱包。

1. 克隆项目并进入目录。

   ```sh
   git clone https://github.com/ok-bunny/RigPilot.git
   cd RigPilot
   ```

2. 将 [`.env.example`](.env.example) 复制为新的 `.env`，首次启动前设置独立的管理员密码 `RIGPILOT_ADMIN_PASSWORD`。
3. 执行 `docker compose up -d --build`，打开[本机控制台](http://127.0.0.1:8080/)。登录后点击 **接入设备**。

**[继续阅读 Ubuntu 和 Windows 接入教程 →](docs/getting-started.zh-CN.md)** 教程提供 Bash 和 PowerShell 命令，覆盖 Agent 配置、一次性注册码、首次心跳和跨设备 HTTPS 接入。示例使用试运行模式，仍会在自己的控制端创建真实设备身份。

## 从全场趋势看单卡表现

在 **总览** 切换 1、6 或 24 小时区间，对照最近采样、均值、最低值和最高值。比较设备能效时，先选定相同的币种和算法。GPU 功耗只统计已上报的显卡，不包含主机其他部件。

| 设备列表 | 单机详情 | 单卡 OC 设置 |
| :---: | :---: | :---: |
| [![按挖矿状态筛选的手机设备卡片](docs/mobile-fleet.png)](docs/mobile-fleet.png) | [![设备算力图在显卡监控上方](docs/mobile-rig.png)](docs/mobile-rig.png) | [![已保存参数、待提交值和高亮的修改项](docs/mobile-oc.png)](docs/mobile-oc.png) |
| 按挖矿状态筛选，也可切换完整表格。 | 先看 24 小时曲线，再逐张检查显卡。 | 对照已保存值和待提交值，核对变化后再决定是否应用。 |

打开 **设备 → 显卡**，在[桌面详情页](docs/rig-details.png)同时查看逐卡算力、能效、温度、功耗和风扇转速。缺少有效读数时会显示缺报状态。单卡调节能力取决于 NVIDIA 硬件、驱动、Agent 本地配置和账号权限。

## 管理飞行表与工作量

一份 **飞行表** 把币种、算法、矿工软件版本、公开收款地址和矿池组合起来。应用前可以逐项核对，并查看已有多少台设备使用。修改矿池库里的记录不会自动改写现有飞行表。编辑正在使用的飞行表时，运行参数可能同步到关联设备。

![三份飞行表，分别列出矿工软件、钱包、矿池和使用设备数](docs/flight-sheets.png)

<details>
<summary><strong>展开查看按设备或归属人统计工作量</strong></summary>

在 **工作量** 里选择时段和币种权重，查看原始积分、折算占比及分配金额。系统根据已上报的采样和手动填写的金额进行估算，实际结算以矿池为准。

![工作量汇总、设备占比和分配明细](docs/workload.png)
</details>

## 组件与部署

| 组件 | 用途与文档 |
| --- | --- |
| [控制端 0.8.80](server/__init__.py) | FastAPI、SQLite 和浏览器界面。[Compose 配置](docker-compose.yml)默认仅监听本机回环地址，状态保存在命名数据卷中。 |
| [Agent 0.8.70](agent/version.py) | 主动注册、采集硬件信息并上报心跳。可[从源码运行](agent/README.md)，也可查看 [Windows 注册应用及便携包](deploy/windows/README-Windows.md) 和 [Ubuntu 打包指南](deploy/linux/README.md)。 |
| [RigPilotOS 0.2.16](deploy/appliance/README.md) | 可选的 Ubuntu 24.04 amd64 有线镜像配方。构建指南列出了所需材料和目标磁盘注意事项。 |

本仓库提供源码和构建说明。请自行配置控制端地址、注册码和矿工软件包。设备身份文件、密码、私钥与助记词应保存在自己的受控环境中。日常巡检可使用只读账号，按实际职责授予运维或管理员权限。
