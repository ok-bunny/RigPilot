# 飞行表里的适配脚本参数

[操作与打包](MINER-ADAPTERS.md) · [English guide](MINER-ADAPTERS.en.md)

适用于控制端 0.8.99 与 Agent 0.9.12。示例脚本版本为 1.1.0。参数随飞行表分别保存，同一份软件可以用于多张参数不同的表。规则只负责描述可执行程序和统计映射，不能自行携带命令行。

## 使用方法

1. 在「矿工软件库 → 脚本」确认软件版本、规则版本和已有平台。Windows 和 Linux 的同版本合并展示。关联数指已保存的飞行表数量，不能据此判断正在运行的设备数。
2. 在「飞行表 → 新建飞行表 → 矿工软件」的「软件库」分组，选择名称带「脚本」的选项。核对钱包和矿池，点击「矿工参数」。各款软件只显示对应的选项。建议保留原表，另建新表验证。
3. 「完成设置」返回编辑器。保存新表不会自动下发。**编辑正在使用的表并保存运行参数可能触发自动同步。**
4. 使用本版脚本时，目标 Agent 需要 0.9.7 或更高，并已上报新版脚本能力。脚本表使用新协议，旧导入表需另行核对后再迁移。查看平台匹配提示，再决定是否手动应用。

## 算法与版本

| 矿工 | 可选算法 | 版本与资源 |
| --- | --- | --- |
| Pearl Miner | `pearlhash`、`quantus`、`proxima`、`tenrai` | GPU。Proxima 2.4.2 起，Quantus 按已核实发行版本从 2.4.7 开放，Tenrai 从 2.4.10 开放。新分支适用于 Windows x64 和 Linux NVIDIA 的兼容原生程序。 |
| SRBMiner-MULTI | `pearlhash`、`quantus`、`kawpow`、`autolykos2`、`etchash`、`ethash`、`firopow`、`progpow_zano`、`evrprogpow`、`meowpow`、`fishhash`、`qhash` | GPU。按实际版本和显卡筛选。PearlHash 从 3.3.1 起，Quantus 从 3.6.4 起，QHash 从 3.1.6 起。 |
| SRBMiner-MULTI | `randomx`、`randomarq`、`ghostrider`、`verushash` | CPU。3.9.4 起已移除 VerusHash。脚本内 16 个算法包含此历史分支，3.9.9 通常显示 15 个。 |
| XMRig | `rx/0`、`rx/wow`、`rx/arq` | CPU，分别面向 XMR、WOW、ARQ。 |

Pearl Miner 原生地址用 `pearl://pool.example.test:3333` 表达，交给程序时使用原生主机和端口。Proxima 使用该模式，账户 ID 为 `0x` 加 64 位十六进制字符。Tenrai 要求 `stratum+tls` 或 `stratum+ssl`。Quantus 另可明确选用 Stratum TCP、SSL 或 TLS。原生地址与明确指定的加密协议不能互换。SRBMiner 脚本使用受支持的 Stratum 协议。参数框不能重复指定算法、矿池、设备、API、钱包或超频参数。

依据 [PF Miner 发布说明](https://github.com/pearlfortune/pearl-miner/releases)、[PF Miner 参数](https://github.com/pearlfortune/pearl-miner/blob/main/docs/options.md)、[SRBMiner 算法列表](https://github.com/doktor83/SRBMiner-Multi)、[SRBMiner 3.9.4](https://github.com/doktor83/SRBMiner-Multi/releases/tag/3.9.4) 和 [XMRig 算法列表](https://xmrig.com/docs/algorithms)。具体平台仍取决于对应发行文件和本机硬件。

## 参数速查

| 预设及当前范围 | 表单项 | 可在额外参数中填写的示例 |
| --- | --- | --- |
| SRBMiner-MULTI，PEARL 或 PRL，GPU | Pearl K1、保持矿池连接、扩展日志 | `--hashrate-report-interval 30` 或 `--retry-time 10` |
| XMRig，CPU | 线程数、CPU 使用百分比提示、Huge Pages、RandomX 1GB Pages、保持矿池连接、使用电池时暂停 | `--print-time=30` 或 `--retry-pause=5` |
| Pearl Miner 2.4.10，PEARL 或 PRL，GPU | 已绑定的 GPU 后端和 CUDA 构建 | `--startup-bench` 是发行包启动脚本中的示例，仅用于需要启动基准测试的场景 |

### SRBMiner

- 自编译包与 GitHub 发行包即使同号，也需要在版本列表中按来源分别选择。上游 [3.7.2 发行说明](https://github.com/doktor83/SRBMiner-Multi/releases/tag/3.7.2) 说明了实验内核 K1。勾选「Pearl K1」会生成一个 `--pearl-k1`。也可以不勾选，改在额外参数里写该开关。两种方式不能同时使用。
- 要复现开了 K1 和连接保活的配置，选择相同的软件版本、钱包、矿池、密码和 Worker 模板，勾选这两个开关，额外参数留空。保活使用 `--keepalive true`，需矿池支持。不要用额外参数覆盖保活。
- [3.9.9 参数表](https://github.com/doktor83/SRBMiner-Multi/blob/3.9.9/Parameters) 还列出日志、重试、强度和设备控制参数。算力报告间隔最低为 10 秒。GPU 选卡、时钟、功耗、脚本等由系统限制。同一脚本也支持 XMR 的 randomx CPU 单挖，切换后改用 CPU 线程、大页等参数，不显示 K1。

### XMRig

- 使用自编译程序时请核实实际程序版本和编译选项。参数示例参考 [v6.26.0 命令行帮助源码](https://github.com/xmrig/xmrig/blob/v6.26.0/src/core/config/usage.h) 和 [配置转换逻辑](https://github.com/xmrig/xmrig/blob/v6.26.0/src/core/config/ConfigTransform.cpp)。实际支持受编译选项、系统和处理器影响。
- CPU 线程留空由程序选择，使用百分比为自动线程布局的提示。RandomX 的 1 GB 大页只适用于具备相应系统配置的 Linux。该勾选项不会自行分配系统大页。
- 网络重试次数、间隔和状态输出频率可参考 `--retries`、`--retry-pause`、`--print-time`、`--health-print-time`。不允许通过额外参数改 API、替换矿池、加载外部模块或改写寄存器。

### Pearl Miner

- 本版本预设在 Windows 上绑定 miner.exe，GPU 后端为自动或 NVIDIA，CUDA 选自动。Linux 须与绑定入口匹配。miner 对应 AMD，miner-cuda12 和 miner-cuda13 分别对应相应 NVIDIA 构建。手动选定 CUDA 后，只能匹配已绑定相应程序的 Linux 平台。原包中同时存在多个程序也不能绕过入口摘要选择其他文件。
- 上游 [2.4.10 参数说明](https://github.com/pearlfortune/pearl-miner/blob/v2.4.10/README.zh-CN.md) 和 [发布说明](https://github.com/pearlfortune/pearl-miner/releases/tag/v2.4.10) 列出矿池、收款地址、工作机、多服务器、代理及 GPU 参数。其中矿池、钱包和 Worker 由飞行表生成。交互界面、代理、设备选择和矿工超频不通过本入口开放。
- [省电参数文档](https://github.com/pearlfortune/pearl-miner/blob/v2.4.10/docs/power-save.md) 说明 `--power-save` 会改变 NVIDIA 驱动设置，且受系统和驱动版本限制。该项不会作为普通额外参数直接下发。

## 校验边界

三款原生预设都可填写额外参数。普通参数按所选软件校验并按字面量传入，含空格的参数值需加引号。不能传 shell 命令、外部脚本、配置文件路径，也不能覆盖钱包、矿池、API 或受管 OC。TLS 随矿池协议确定。通过格式和冲突检查只代表 RigPilot 可以传递该参数，具体程序是否实现仍以对应版本和平台为准。通用导入、双挖、WSL 及指定 GPU 编号不在本次扩展范围内。
