# 原包与独立适配脚本

[English](MINER-ADAPTERS.en.md) · [项目入门](../docs/getting-started.zh-CN.md) · [矿工参数](MINER-PRESET-OPTIONS.md)

控制端 0.9.5 支持从飞行表直接选择三款软件的 GitHub 发行版本。适配脚本为 1.1.0，使用新版选项的目标设备需要 Agent 0.9.7 或更高版本。同一套脚本可复用多个软件版本和算法，主挖与副挖分别选择算法。

## 使用 GitHub 发行版

1. 管理员先按[示例与打包](#示例与打包)制作独立脚本 ZIP。在「矿工软件库 → 上传或更新脚本」登记对应脚本 ZIP。若已有对应脚本，可直接打开飞行表。选择 GitHub 版本不需要预先上传或手动绑定软件包。
2. 在「飞行表」新建或编辑，选择带「脚本」前缀的矿工软件。在「矿工版本 / 软件包」选择版本。**官方**表示 GitHub 正式发布，**测试**包括 GitHub 预发布和手动上传的本地包。下载到缓存不改变原来源。版本号相同时可通过来源提示、可用平台和绑定信息区分。
3. 选择算法并核对钱包币种、矿池协议、Worker 和矿工参数。不同算法对设备和版本有不同要求。切换后若已有选项不再适用，请重新选择，避免沿用上一币种的矿池地址。
4. 首次保存 GitHub 版本时，控制端只为所选版本准备符合脚本的平台包，检查发行来源、文件、平台、原生入口和摘要。下一次可复用匹配的缓存。若平台缺失或校验失败，请检查版本及发行文件，无需上传同号本地文件替代。已经绑定的同号本地表和 GitHub 表互不改写。
5. 核对设备的 Agent 版本与脚本能力，再手动应用新表。原内置模式继续可用。SRBMiner 脚本双挖需 Agent 0.9.8 或以上及对应能力，详见[两种模式和显卡分配](../docs/flight-sheets.zh-CN.md)。WSL 或矿工命令行 OC 使用兼容的内置模式。

GitHub 目录由控制端后台获取，三款软件各查最近 50 条发行记录，只保留能识别的平台文件。离线时可使用已有目录或内置候选，首次下载仍需要控制端能访问上游。官方预发布不是默认稳定版。通用脚本保留本地绑定方式。

## 上传本地版本

在「矿工软件库 → 登记软件包」上传 Windows x64 ZIP 或 Linux x86_64 tar.gz，填写实际登记的版本。点对应脚本的「管理绑定」，核对版本和平台后关联。每个来源、脚本、版本和平台只能选择一份对应的原包。旧绑定在迁移时保持原有标识，并注明本地来源。手工上传的自编译包即使与上游同名也标为「测试」。

## 何时需要更新 Agent

- 只更换软件发行版本，已有受信任的启动、参数和统计协议能覆盖时，可以复用当前脚本。只调整现有协议允许的脚本规则时，可以单独更新脚本。
- GitHub 来源隔离和新版多算法脚本需要 Agent 0.9.7 及以上，并同时上报 `managed_mining.flight_scripts.v1`、`managed_mining.flight_scripts.v2` 和托管进程能力。旧本地 1.0.0 脚本与其获准任务仍按 v1 核对。当前脚本更新至 1.1.0 后，重新应用该脚本需先完成 Agent 更新。
- 更新脚本不会自动给设备换表或升级。正在执行的旧任务保留已授权的原包和摘要。更新脚本后如需按新规则运行，应在设备能力满足时重新应用。**直接修改已在使用的飞行表并保存运行参数仍可能触发配置同步。**
- 修改脚本时递增 `script_version`。不能用不同内容覆盖同一版本。新版会复核存量绑定和已保存的表，冲突时保留原脚本。

## 四个文件的分工

| 文件 | 入口或内容 | 责任 |
| --- | --- | --- |
| `h-manifest.conf` | 单个 `[miner]` 节 | 脚本标识、名称、脚本版本、原生处理方式、平台入口及算法 |
| `h-config.py` | `configure(algorithm)` | 确定资源类型和可选币种 |
| `h-run.py` | `launch(platform, release, algorithm)` | 按平台、版本和算法生成原生启动方案或结构化参数映射 |
| `h-stats.py` | `stats(platform, release, algorithm)` | 指定采样来源、API 路径或日志字段、份额与单位映射 |

受限解释器只接受单个规定签名的函数、局部赋值、短字面量、列表、字典、受限字典展开、输入字段与字符串的相等或不等判断、条件分支和返回。脚本没有调用、导入、循环、任意属性或文件访问能力。它们只接收公开的软件信息。钱包、密码、端口、进程校验和系统操作由 Agent 负责，脚本无法读出这些值。脚本 ZIP 上限 64 KiB，单个文件 4 KiB，全部正文合计 8 KiB，最多 16 个算法。

沿用 [HiveOS 的职责分工](https://github.com/minershive/hiveos-linux/blob/master/hive/miners/MINERS.md)。原包附带的 Bash、PowerShell 和批处理文件仍作为静态资料，不能直接拿来在设备上执行。可对照厂商参数说明及合成统计样本编写适配函数。新增普通程序可复用已有的启动字段和本地统计类型。若程序需要新权限、专有启动协议或新的统计来源，仍需要更新可信代码。

## 示例与打包

| 示例目录 | 运行方式 | 统计 |
| --- | --- | --- |
| [srbminer](miner-scripts/srbminer/) | 复用已验证的 SRBMiner 原生启动，兼容多种 GPU 与 CPU 算法 | 本机 HTTP 按算法匹配，支持份额、总量和可核验的显卡映射 |
| [xmrig](miner-scripts/xmrig/) | XMR、WOW、ARQ 三种 CPU 算法 | 本机 `/2/summary` |
| [pearlminer](miner-scripts/pearlminer/) | Pearl、Quantus、Proxima、Tenrai，Windows miner.exe，Linux miner-cuda12 | 当前进程的日志，按原生单位归一化 |
| [onezerominer](miner-scripts/onezerominer/) | 脚本 1.0.0，原包 1.8.9，Windows 与 Linux 使用本地绑定，可选择 6 种算法之一 | 本机统计接口，按矿工设备顺序匹配；[参数示例](../docs/flight-sheets.zh-CN.md) |

在已安装控制端 Python 依赖的环境中，从项目根目录执行。Windows 上可将 `python3` 换为 `python.exe`。输出为可单独登记的 ZIP，不含原包。输入目录只能有上述四个文件。已有同名输出会被拒绝，避免误覆盖。

```sh
python3 -m scripts.pack_miner_script scripts/miner-scripts/srbminer --output srbminer-scripts-1.1.0.zip
python3 -m scripts.pack_miner_script scripts/miner-scripts/pearlminer --output pearlminer-scripts-1.1.0.zip
python3 -m scripts.pack_miner_script scripts/miner-scripts/xmrig --output xmrig-scripts-1.1.0.zip
python3 -m scripts.pack_miner_script scripts/miner-scripts/onezerominer --output onezerominer-scripts-1.0.0.zip
```

打包后可以把本地准备的脱敏样本交给 `--sample` 校验，同时指定 `--release`、`--platform` 和 `--algorithm`。新版本仍需核对入口文件、命令行、统计路径、单位和程序来源。脚本版本和原包版本独立，绑定新版本不会自动升级旧表选定的版本。[参数速查](MINER-PRESET-OPTIONS.md)

## 历史配置与接口

已保存的内置飞行表可以继续使用。建议另建一张表验证脚本，确认设备身份、版本、进程、最新算力和份额，再决定是否替换运行中的配置。

| 请求 | 作用 |
| --- | --- |
| GET `/api/miner-scripts` | 读取脚本、原包绑定、版本来源、平台及各版本算法 |
| POST `/api/miner-scripts/upload` | 管理员提交 ZIP 的原始字节，类型为 application/octet-stream |
| POST `/api/miner-scripts/{key}/bind` | 以脚本摘要和 1–32 条原包标识、平台及摘要建立绑定 |
| POST `/api/miner-scripts/{key}/unbind` | 解除无引用的绑定，保留原包 |
| DELETE `/api/miner-scripts/{key}` | 按脚本摘要删除未绑定的脚本 |

普通列表不返回脚本源码。内部保留既有下载路径前缀以兼容入口转发，只有新的协议和经验证的绑定可用于脚本任务。
