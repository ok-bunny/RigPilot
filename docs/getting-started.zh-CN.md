# 接入第一台 RigPilot 设备

[English](getting-started.md) · [项目简介](../README.zh-CN.md) · [飞行表实操](flight-sheets.zh-CN.md)

本教程会让一台名为 `demo-rig` 的设备出现在你的控制台里，并持续上报心跳。初次体验时，可以把控制端和 Agent 都放在同一台 Ubuntu 或 Windows 电脑上。准备 Git、带 Compose v2 的 Docker，以及带 `venv` 和 `pip` 的 Python 3.12。Windows 上的 Docker 选择 Linux 容器模式。Agent 用普通用户运行即可，这次体验也用不到独立显卡、矿工软件、钱包或矿池。

## 1. 启动控制端

克隆项目并进入目录。后续命令均从仓库根目录执行。

```text
git clone https://github.com/ok-bunny/RigPilot.git
cd RigPilot
```

在新克隆的目录里创建自己的配置文件。Ubuntu 使用以下命令。

```bash
umask 077
cp -n .env.example .env
nano .env
```

Windows 使用 PowerShell。

```powershell
if (-not (Test-Path -LiteralPath .env)) { Copy-Item .env.example .env }
notepad .env
```

用密码管理器生成新的管理员密码，填入 `RIGPILOT_ADMIN_PASSWORD`。例如，32 位随机字母数字串可直接用于 Compose，无须转义。将密码保存在密码管理器中，稍后登录时会用到。本教程保留默认用户名 `RIGPILOT_ADMIN_USERNAME=admin`。保存并关闭编辑器，然后启动控制端。

```text
docker compose up -d --build
docker compose ps
```

打开[本机健康检查页](http://127.0.0.1:8080/api/health)，确认返回的 JSON 含有 `"status":"ok"` 和 `"enrollment_protocol":"rigpilot.enrollment.v2"`。再用浏览器打开[本机控制台](http://127.0.0.1:8080/)，以 `admin` 登录。`.env` 中的密码用于首次建库。如果在首次设置向导中修改了密码，之后请用新密码登录。

## 2. 准备 Agent

同机体验可以直接使用当前仓库。若 Agent 在另一台设备运行，请在该设备上也克隆项目，并按本节后面的说明配置 HTTPS。保留完整仓库目录，Agent 会从 `server/` 导入共用模块。

**Ubuntu（Bash）**

```bash
python3.12 -m venv .venv-agent
.venv-agent/bin/python -m pip install -r agent/requirements.txt
.venv-agent/bin/python -m agent --version
install -d -m 700 "$HOME/.local/share/rigpilot-demo"
cfg="$HOME/.local/share/rigpilot-demo/agent.json"
nano "$cfg"
```

**Windows（PowerShell）**

```powershell
py -3.12 -m venv .venv-agent
.\.venv-agent\Scripts\python.exe -m pip install -r agent\requirements.txt
.\.venv-agent\Scripts\python.exe -m agent --version
$agentDir = Join-Path $env:LOCALAPPDATA "RigPilotDemo"
New-Item -ItemType Directory -Force -Path $agentDir | Out-Null
$cfg = Join-Path $agentDir "agent.json"
notepad $cfg
```

本次源码的版本命令应输出 `RigPilot Agent 0.9.15`。将以下内容粘贴到刚打开的 `agent.json`，以 UTF-8 保存。接下来的注册命令在同一个终端里执行。

```json
{
  "server_url": "http://127.0.0.1:8080",
  "name": "demo-rig",
  "state_file": "identity.json",
  "dry_run": true
}
```

**如果 Agent 在另一台设备**，请把 `server_url` 改成自己的控制端 HTTPS 地址，例如 `https://controller.example.org`。上面的回环地址始终指向 Agent 所在的那台机器。在控制端主机上配置反向代理，让它使用 Agent 信任的证书，并将请求转发到 `127.0.0.1:8080`。在 `.env` 中把 `FORWARDED_ALLOW_IPS` 设置为 Uvicorn 实际看到的代理来源 IP，设置 `RIGPILOT_REQUIRE_HTTPS=true`，再运行 `docker compose up -d`。如使用私有证书机构，在 Agent 配置中把 `ca_bundle` 指向该机构的 PEM 证书文件。先在设备上确认能够打开这个 HTTPS 地址的 `/api/health`，再申请注册码。

## 3. 注册并发送第一次心跳

<p align="center"><img src="enroll.png" width="280" alt="接入设备窗口，包含接入方式、设备显示名称和有效时长"></p>

图中显示的是默认名称。生成注册码前，把它改为 `demo-rig`。

1. 在控制台点 **接入设备**。也可以从首次设置向导进入 **设备接入 → 打开设备接入**。
2. 选择 **接入新设备**，将设备显示名称填为 `demo-rig`，选择有效时长，点击 **生成注册码**。请在窗口关闭前复制，注册码只显示一次。
3. 在 Agent 终端运行对应平台的命令。在隐藏输入提示处粘贴注册码并回车。这一步会实际注册设备、生成设备身份并发送心跳。试运行模式也会完成注册。

**Ubuntu**

```bash
read -r -s -p '设备注册码: ' RIGPILOT_ENROLLMENT_TOKEN
echo
export RIGPILOT_ENROLLMENT_TOKEN
.venv-agent/bin/python -m agent --config "$cfg" --once --dry-run
unset RIGPILOT_ENROLLMENT_TOKEN
```

**Windows**

```powershell
$code = Read-Host "设备注册码" -AsSecureString
$env:RIGPILOT_ENROLLMENT_TOKEN = [System.Net.NetworkCredential]::new("", $code).Password
try {
    .\.venv-agent\Scripts\python.exe -m agent --config $cfg --once --dry-run
} finally {
    Remove-Item Env:RIGPILOT_ENROLLMENT_TOKEN
    $code.Dispose()
}
```

成功后，在控制台的 **设备** 页面应能看到 `demo-rig`。打开详情，核对操作系统和最后在线时间。Agent 会把 `identity.json` 保存到 `agent.json` 同一目录，之后用它发送心跳。请把这个私有目录留在原设备上，限制为运行用户和管理员可访问。

## 4. 保持在线并查看读数

在原终端再次启动 Agent。这次省略注册码和 `--once`，让它在前台持续运行。示例配置会继续启用试运行模式。

| 平台 | 命令 |
| --- | --- |
| Ubuntu | `.venv-agent/bin/python -m agent --config "$cfg"` |
| Windows | `.\.venv-agent\Scripts\python.exe -m agent --config $cfg` |

观察设备列表的 **状态/最后在线时间** 是否随多次心跳更新。Agent 采集到数据后，会显示 CPU 和内存读数。有矿工软件运行并上报统计时，才能看到算力。按 Ctrl+C 结束 Agent。需要停止控制端时，在控制端主机运行 `docker compose down`。数据库和控制端密钥保存在命名数据卷内，下次执行 `docker compose up -d` 时可继续使用。

### 看懂第一次上报

打开 **设备**，先检查最近一次心跳。在线状态和挖矿状态是两个独立指标。按本教程接入后，设备在线但未挖矿属于正常情况。

- 选择 **全部 / 挖矿 / 不挖矿** 筛选设备。查看每一行的在线状态，就能区分设备离线和在线空闲。
- 在手机上点 **表格** 查看完整列，点 **卡片** 切回。点设备名称可打开详情。
- 设备上报显卡后，打开 **显卡** 标签。[24 小时算力图与显卡监控](rig-details.png)展示当前选中设备的数据。新设备可能暂时没有算力采样。GPU 功耗不包含主机其他部件。

## 可选连接设置

只有一个控制端入口时，继续使用 `server_url` 即可。公开源码没有预设列表，可以直接跳到下一节。

1. 如果**同一套控制端**提供多个入口，在私有 `.env` 中设置 `RIGPILOT_CONTROLLER_NODES`，用英文逗号分隔 2 至 10 个互不重复的 HTTPS 源地址。运行 `docker compose up -d`，逐一确认各入口的证书有效且接入同一套服务。
2. 如需首次注册时自动选择和运行中断线切换，在私有构建副本的 [bootstrap_origins.py](../agent/bootstrap_origins.py) 中设置 `TRUSTED_ORIGINS`，再打包 Agent。两端使用相同的可信列表。请勿提交这份私有配置。制作镜像时参阅[首次启动说明](../deploy/appliance/README.md)。
3. 先在 **设备** 中选一台在线设备，点击测速并等待这台设备回报结果。测速本身不会改变连接。切换后确认设备已发回新心跳，再考虑批量切换。

设备列表和详情页顶部的眼睛图标可以统一切换地址显隐。屏幕遮盖只影响展示，已获授权的用户仍可读取原始数据。

## 5. 从心跳到飞行表

快速入门的 `dry_run` 会保留设备身份和心跳。要实际运行软件，还需要在目标机上配置托管挖矿、下载权限与运行目录。确认新版 Agent 心跳声明脚本能力后，再选择远程应用。

1. 在 **钱包** 添加公开收款地址，在 **矿池** 保存与币种匹配的连接信息。飞行表会复制当时的矿池设置。
2. 在 **矿工软件库 → 上传或更新脚本** 添加适配脚本。首次部署可以从本仓库的脚本目录打包。矿工软件和适配脚本独立更新。
3. 打开 **飞行表 → 新建飞行表**，选择带“脚本”标识的软件、版本来源和一种算法。选择钱包与矿池，核对 **矿工参数** 后保存。新建表默认未分配设备。

[按图完成第一次脚本打包、GitHub 选版和单机验证](flight-sheets.zh-CN.md)

## 6. 核对显卡运行状态

选择 **设备 → 显卡**。先检查 24 小时算力曲线与逐卡读数，再从 **OC 设置 → 运行记录** 查看目标功耗上限、驱动上限、执行上限和实际功耗。读数过期时请等待新样本，单次实耗不能说明限额是否有效。

支持调节的设备可以在 **OC 模板** 中预览匹配的显卡。单卡设置优先于飞行表指定模板，其次是匹配算法和显卡的模板，最后才是默认模板。预览不会发出设备指令。可选策略默认关闭。改动前保留原参数和独立管理入口。

### 显卡换槽后核验 OC

1. 等待新心跳，对照设备上的显卡 UUID。换槽后编号可能变化，同型号显卡也要逐张核实。
2. 若仍显示 **保护中**，检查运行记录、驱动错误和散热情况。出现掉卡、需要复位或身份无法核实的提示时，先排查设备。不要清空本地保护记录。
3. 确认显卡身份和驱动状态后，再对对应的卡应用已核实的参数。等待至少 60 秒连续带载采样，确认页面显示 **持续生效**。若一直 **待确认**，比较实际频率、执行功耗上限和温度。

## 升级已有设备

0.9.12 改进了更新交接时的退出流程。首次从较早版本升级时，仍由原 Agent 负责退出。先选一台设备，记录版本和正在运行的飞行表，再单独提交升级。若提示等待旧进程退出超时，请等待回滚结束，确认当前版本、心跳和矿工状态，避免同时启动第二个 Agent。

更新成功后，等待两个有效心跳并核对版本，再决定是否升级其余设备。上传到发布库和向设备下发是两个独立操作。

| 设备状态 | 操作 |
| --- | --- |
| 本教程中的源码试运行 | 停止前台进程，更新源码和依赖，使用相同的配置与身份文件重新启动。 |
| 已注册，仍在使用 Bootstrap v1 | 先在本机执行对应平台的[维护预检](../deploy/BOOTSTRAP-V2.md)。核实来源、权限和剩余空间后才迁移。保留原身份，无需重新注册。 |
| Bootstrap v2，且控制端显示可更新 | 先升级控制端，再将对应平台的更新包上传到 **被控端版本**。Windows 使用便携完整 ZIP，Linux 使用 OnlineUpdate 包。先选一台验证版本和连续心跳，再考虑批量操作。 |

普通在线升级保留固定启动器和更新器。上传版本不触发设备升级。维护包只用于本机操作。公开配方从自行构建的同版完整包生成，详见[构建说明](../deploy/BUILD-AND-TEST-GATES.md)。如果旧安装来自不同分发方，先核实兼容性。

## 常见问题

| 现象 | 检查方法 |
| --- | --- |
| 浏览器打不开控制台 | 在控制端主机运行 `docker compose ps` 和 `docker compose logs --tail 50 rigpilot`。确认首次启动所需的密码已填写，且 8080 端口可用。 |
| 改了 `.env` 还是登录失败 | 已有数据库使用已保存的账号。用上次在控制台设置的密码登录。 |
| Agent 报地址或证书错误 | 从设备本身检查控制端地址、端口和证书域名。如用私有 CA，也核对 `ca_bundle` 的 PEM 路径。 |
| 注册中途断线 | 保留原配置、身份目录和待完成注册文件，用同一配置重试。需要再次输入注册码时，使用原来的码。收到注册码无效或过期的明确拒绝后，再生成新码。 |
| 设备出现一次后又离线 | `--once` 只发一次心跳就退出。使用第 4 步的前台命令持续上报。 |
| 看不到适配脚本 | 确认已上传脚本 ZIP。只有厂商原包时，还需要建立脚本绑定或选择 GitHub 版本。 |
| 设备无法应用新版脚本 | 检查 Agent 版本、心跳时间、试运行开关、托管挖矿和下载权限，再检查版本支持的平台和算法。 |
| 更新结果迟迟未确认 | 查看本机维护记录、启动器状态及最近心跳。等待当前事务完成，避免重复启动更新或删除状态文件。 |
