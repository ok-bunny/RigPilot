# Your first RigPilot device

[简体中文](getting-started.zh-CN.md) · [Project overview](../README.md) · [Flight sheet tutorial](flight-sheets.md)

This walkthrough ends with a device named `demo-rig` reporting to your dashboard. For the shortest setup, run the controller and Agent on the same Ubuntu or Windows machine. You need Git, Docker with the Compose v2 plugin, and Python 3.12 with `venv` and `pip`. On Windows, use Docker in Linux container mode. Use a regular user account for the Agent. A GPU, miner, wallet and pool are all optional for this exercise.

## 1. Start the controller

Clone the project and open its directory. Run the remaining commands from this directory.

```text
git clone https://github.com/ok-bunny/RigPilot.git
cd RigPilot
```

On a fresh checkout, create your private settings file. On Ubuntu, use the following commands.

```bash
umask 077
cp -n .env.example .env
nano .env
```

On Windows, use PowerShell.

```powershell
if (-not (Test-Path -LiteralPath .env)) { Copy-Item .env.example .env }
notepad .env
```

Set `RIGPILOT_ADMIN_PASSWORD` to a new, password-manager-generated value. A random alphanumeric string of 32 characters works with Compose without escaping. Save the password in your password manager for the next step. Leave `RIGPILOT_ADMIN_USERNAME` as `admin` for this tutorial. Save and close the editor, then start the controller.

```text
docker compose up -d --build
docker compose ps
```

Open the [local health endpoint](http://127.0.0.1:8080/api/health). The JSON response should contain `"status":"ok"` and `"enrollment_protocol":"rigpilot.enrollment.v2"`. Open the [local dashboard](http://127.0.0.1:8080/) and sign in as `admin`. The password in `.env` initializes a new database. If you change the password in the first-login wizard, use the new one on subsequent logins.

## 2. Prepare the Agent

Use the same checkout for a local Agent. For a separate device, clone the project on that device as well and configure HTTPS as described below. Keep the whole repository together because the Agent imports shared modules from `server/`.

**Ubuntu (Bash)**

```bash
python3.12 -m venv .venv-agent
.venv-agent/bin/python -m pip install -r agent/requirements.txt
.venv-agent/bin/python -m agent --version
install -d -m 700 "$HOME/.local/share/rigpilot-demo"
cfg="$HOME/.local/share/rigpilot-demo/agent.json"
nano "$cfg"
```

**Windows (PowerShell)**

```powershell
py -3.12 -m venv .venv-agent
.\.venv-agent\Scripts\python.exe -m pip install -r agent\requirements.txt
.\.venv-agent\Scripts\python.exe -m agent --version
$agentDir = Join-Path $env:LOCALAPPDATA "RigPilotDemo"
New-Item -ItemType Directory -Force -Path $agentDir | Out-Null
$cfg = Join-Path $agentDir "agent.json"
notepad $cfg
```

For this source revision the version command should print `RigPilot Agent 0.9.15`. Paste the configuration below into the new `agent.json` and save it as UTF-8. Keep this terminal open for enrollment.

```json
{
  "server_url": "http://127.0.0.1:8080",
  "name": "demo-rig",
  "state_file": "identity.json",
  "dry_run": true
}
```

**For a separate device**, replace `server_url` with the HTTPS origin of your own controller, for example `https://controller.example.org`. The loopback address above always points to the machine running the Agent. On the controller host, have a reverse proxy with a certificate trusted by the Agent forward to `127.0.0.1:8080`. Set `FORWARDED_ALLOW_IPS` to the proxy's actual peer IP as seen by Uvicorn and `RIGPILOT_REQUIRE_HTTPS=true` in `.env`, then run `docker compose up -d`. For a private certificate authority, set `ca_bundle` in the Agent configuration to your PEM CA bundle. Verify that the device can open `/api/health` at the HTTPS origin before requesting a code.

## 3. Enroll and send one heartbeat

<p align="center"><img src="enroll.png" width="280" alt="Enrollment dialog with new-device mode, a display name and code lifetime"></p>

The screenshot shows the default name. Replace it with `demo-rig` before generating the code.

1. On the dashboard, select **接入设备** (Enroll device). In the first-login wizard you can also select **设备接入 → 打开设备接入**.
2. Select **接入新设备** (New device), enter `demo-rig` as the display name, select the validity period and click **生成注册码** (Generate code). Copy the code while the dialog is open. It is shown once.
3. In the Agent terminal, use the commands for your OS. Paste the code at the hidden prompt and press Enter. Registration creates a device identity even in dry-run mode.

**Ubuntu**

```bash
read -r -s -p 'Enrollment code: ' RIGPILOT_ENROLLMENT_TOKEN
echo
export RIGPILOT_ENROLLMENT_TOKEN
.venv-agent/bin/python -m agent --config "$cfg" --once --dry-run
unset RIGPILOT_ENROLLMENT_TOKEN
```

**Windows**

```powershell
$code = Read-Host "Enrollment code" -AsSecureString
$env:RIGPILOT_ENROLLMENT_TOKEN = [System.Net.NetworkCredential]::new("", $code).Password
try {
    .\.venv-agent\Scripts\python.exe -m agent --config $cfg --once --dry-run
} finally {
    Remove-Item Env:RIGPILOT_ENROLLMENT_TOKEN
    $code.Dispose()
}
```

After a successful run, look for `demo-rig` under **设备** (Devices). Open its details and check its OS and last-seen time. The Agent saves `identity.json` next to `agent.json` and uses it for subsequent heartbeats. Keep this private directory on its original device and accessible only to its user and administrators.

## 4. Watch the device stay online

Run the Agent again, without the code or the `--once` flag. It stays in the foreground. The example configuration keeps dry-run enabled.

| Platform | Command in the same terminal |
| --- | --- |
| Ubuntu | `.venv-agent/bin/python -m agent --config "$cfg"` |
| Windows | `.\.venv-agent\Scripts\python.exe -m agent --config $cfg` |

Watch **状态/最后在线时间** (Status / last seen) in the device list across successive heartbeats. CPU and memory readings appear as the Agent collects them. Hashrate requires a running miner that reports statistics. Press Ctrl+C to stop the Agent. To stop the controller, run `docker compose down` on its host. The named data volume keeps the database and controller secret for the next `docker compose up -d`.

### Read the first reports

Open **设备** (Devices). First check the last heartbeat. The mining filter answers a separate question. A device can be online and idle, which is normal during this walkthrough.

- **全部 / 挖矿 / 不挖矿** show all rigs, mining rigs or rigs without confirmed mining. Check the status on each row to distinguish an offline rig from an idle one.
- On a phone, **表格** switches to the full table and **卡片** switches back. Tap a rig's name to open its details.
- For a rig reporting GPUs, open **显卡**. The [24-hour chart and GPU monitor](rig-details.png) show the selected rig's data. A newly enrolled rig may have no samples yet. GPU power excludes the rest of the host.

## Optional connection settings

For a single controller, keep using `server_url`. The public build ships with an empty list. Skip this section if you only have one way to reach your controller.

1. For multiple ways to reach the **same controller**, set `RIGPILOT_CONTROLLER_NODES` in your private `.env` to 2–10 distinct HTTPS origins, separated by commas. Run `docker compose up -d`. Check certificates and verify that each origin reaches the same deployment.
2. For automatic selection at enrollment and failover during operation, set `TRUSTED_ORIGINS` in a private build copy of [bootstrap_origins.py](../agent/bootstrap_origins.py) before packaging the Agent. Use the same trusted origins on both sides. Keep this configuration out of source control. For image builds, follow the [first-boot guide](../deploy/appliance/README.md).
3. Test one online device from **设备** first. Request a latency check and wait for the device's result. After a switch, confirm a fresh heartbeat before using the batch action. A latency check alone does not change the connection.

The eye icon in the device list and detail view toggles address visibility. Hiding an address on screen does not restrict an authorized user's access to the data.

## 5. From a heartbeat to a flight sheet

The `dry_run` configuration retains the device identity and keeps sending heartbeats. Running a miner requires a managed installation with downloads enabled and protected runtime directories. Verify script support on the next heartbeat before applying a sheet.

1. Add a public payout address under **钱包** (Wallets) and a compatible endpoint under **矿池** (Pools). Each sheet keeps a copy of the selected pool settings.
2. Add an adapter under **矿工软件库 → 上传或更新脚本** (Miner library → Upload or update script). You can build the ZIP from this checkout. The miner and adapter have separate release cycles.
3. Under **飞行表 → 新建飞行表** (Flight sheets → New), choose a miner marked **脚本**, its release source and one algorithm. Select a wallet and pool, review **矿工参数** (Miner options) and save. A new sheet starts with no assigned rigs.

[Build a script, choose a GitHub release and verify one device](flight-sheets.md)

## 6. Read GPU status

Open **设备 → 显卡** (Devices → GPUs). Compare the 24-hour chart with individual readings. **OC 设置 → 运行记录** (GPU settings → History) shows the target, driver and enforced power limits alongside measured draw. Wait for a fresh sample if a reading has expired. A single power measurement cannot confirm an enforced limit.

On supported devices, use **OC 模板** (OC templates) to preview which GPUs match. Per-card settings take priority, followed by the flight sheet's explicit template, matching algorithm and GPU templates, and the default. A preview sends no device commands. Optional policies start disabled. Keep a copy of working settings and an independent way to manage the host before making changes.

### Check OC after moving a card

1. Wait for a fresh heartbeat and match each GPU by UUID. Slot changes can reorder cards, even two of the same model.
2. If a card shows **保护中** (Protected), review its history, driver events and cooling. Resolve device loss, required resets and identity conflicts before applying settings. Keep the local protection records intact.
3. After confirming the card and driver state, apply the reviewed settings to that card. Look for **持续生效** (Verified) after at least 60 seconds of matching samples under load. If **待确认** (Unconfirmed) persists, compare measured clocks with the enforced power limit and temperature.

## Upgrade an existing installation

Agent 0.9.12 bounds shutdown after the updater takes ownership. During the first upgrade from an older version, the old Agent still handles shutdown. Start with one device. Record the running version and flight sheet before submitting the update. If the old process times out, wait for rollback and check the version, heartbeat and miner status before retrying. Avoid starting a second Agent.

Allow two authenticated heartbeats and verify the version before rolling out to other devices. Uploading an archive and starting a device update are separate operations.

| Installation | What to do |
| --- | --- |
| Source-based quick start | Stop the foreground process, update the checkout and dependencies, then restart with the same configuration and identity. |
| Already enrolled with Bootstrap v1 | Run the matching [local maintenance preflight](../deploy/BUILD-AND-TEST-GATES.md#bootstrap-v2-maintenance). Verify the package source, permissions and free space before migrating. Reuse the existing identity. |
| Bootstrap v2 with update readiness confirmed | Upgrade the controller first. Upload the Windows portable ZIP or Linux OnlineUpdate archive under **被控端版本** (Agent releases). Try one device, verify the new version and successive heartbeats, then consider a batch. |

Routine online updates keep the installed launcher and updater. Uploading a release does not apply it. Maintenance kits run locally. The public recipe uses a matching full archive you build yourself. Check compatibility before using it on an installation from another distributor.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| The browser cannot open the dashboard | Run `docker compose ps` and `docker compose logs --tail 50 rigpilot` locally. Check that the initial password is set and that port 8080 is available. |
| Login fails after editing `.env` | An existing database uses its saved account. Sign in with the password last set in the dashboard. |
| The Agent rejects the address or certificate | Check the origin from the device itself, including the port and certificate hostname. For a private CA, check the PEM path in `ca_bundle`. |
| Registration was interrupted | Keep the same config, identity directory and pending enrollment journal. Retry using the same code if requested. After a definite rejection for an invalid or expired code, request a fresh one. |
| The device appears once, then goes offline | A run with `--once` exits after the heartbeat. Start the foreground command in step 4 to keep reporting. |
| No script in the editor | Check that you uploaded the script ZIP. For a vendor package, bind the original archive or select a GitHub release. |
| A device cannot use the new script | Check the Agent version and heartbeat, dry-run mode, managed mining, downloads, platform and algorithm support. |
| An upgrade is waiting for confirmation | Review the local maintenance record, launcher status and latest heartbeat. Allow the transaction to finish before retrying. Keep the state files. |
