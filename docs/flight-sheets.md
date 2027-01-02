# Build and check a script-based flight sheet

[简体中文](flight-sheets.zh-CN.md) · [Quick start](getting-started.md) · [Project overview](../README.md)

This walkthrough creates a new, unassigned sheet for **Pearl Miner 2.4.10 and Quantus**. You can stop after saving it. Running a miner is a separate operation. The Chinese labels below match the dashboard.

| Item | Example | Purpose |
| --- | --- | --- |
| Adapter script | Pearl Miner 1.1.0 | Tells the Agent which launch options and statistics format to use. |
| Miner release | 2.4.10 | The program that runs on the selected device. |
| Algorithm | `quantus` | Determines the available wallet, pool and resource choices. |
| Agent | 0.9.15 | Checks the script, platform and executable before running the saved configuration. |

## 1. Register the adapter

In **矿工软件库 → 适配脚本** (Miner library → Adapters), check whether Pearl Miner 1.1.0 is already listed. If it is, skip to step 2. A fresh controller needs a script upload by an administrator.

Run the commands below from the repository root, in the [quick start](getting-started.md) environment. The packaging tool writes a new ZIP and refuses to replace an existing file.

**Ubuntu**

```bash
.venv-agent/bin/python -m scripts.pack_miner_script scripts/miner-scripts/pearlminer --output pearlminer-1.1.0.zip
```

**Windows PowerShell**

```powershell
.\.venv-agent\Scripts\python.exe -m scripts.pack_miner_script scripts\miner-scripts\pearlminer --output pearlminer-1.1.0.zip
```

Confirm that the tool reports `"ok": true`, `"key": "pearlminer"` and `"script_version": "1.1.0"`. Choose **上传或更新脚本** (Upload or update script), select the ZIP, and verify the version in the list. The ZIP contains four adapter files. Keep the vendor executable in its original archive.

![Miner library with three adapters and the package binding controls](script-library.png)

## 2. Choose a source

| I want to use… | Steps |
| --- | --- |
| A compatible GitHub release | Go directly to **飞行表 → 新建飞行表** (Flight sheets → New). The editor lists eligible releases. The first save can take longer while the controller downloads and checks the selected platform packages. |
| My own build | Under **矿工软件库**, use **登记软件包** to register the original archive for each platform. Use **管理绑定** on the adapter to match its version and executable. Then choose the local entry in the editor. |

A stable GitHub release is labeled **官方**. Prereleases and local builds are labeled **测试**. This label describes the source, not a test result. When version numbers match, check the source hint and platform list before saving. The controller does not silently substitute a local build when a GitHub download fails.

## 3. Save a new sheet

1. In **钱包** (Wallets), add a public payout address for the coin you will mine. Never enter a seed phrase or private key.
2. Create a new sheet, give it a distinct name, and select **脚本 · Pearl Miner** under **矿工软件** (Miner).
3. Set **矿工版本 / 软件包** to **2.4.10 · 官方**, then choose **quantus** under **算法** (Algorithm). Verify the platform indicator. The exact release list depends on the upstream catalog.
4. Select the matching wallet and a compatible pool. Use the endpoint and protocol published by your pool. The reserved address in the screenshot is only an example. After changing the wallet, check the currency, protocol and port in **已保存矿池** (Saved pools). Selecting a pool copies its address and password into this sheet. You can edit that copy independently.
5. Open **矿工参数** (Miner options) to review the backend and optional flags. Keep wallet, pool, API and GPU controls in their dedicated fields. Click **保存飞行表** (Save), then reopen the sheet to confirm the source, version, algorithm and assigned device count.

![Example of a saved local build and a GitHub release shown as separate choices](flight-sheets.png)

**Editing an assigned sheet can synchronize the new settings to devices already using it.** For an experiment, make a separate sheet and keep the current one available.

### Set the Worker and miner options

1. Open **矿工参数** (Miner options). The first field, **Worker 名称模板**, uses `%WORKER_NAME%` for the device display name. Both legs share it.
2. Expand **常用参数** (Common options) below each leg’s **命令行参数** (Arguments) box. Click a flag and edit the selected value. Replace numeric placeholders such as `x` before saving. Switches accept `true` or `false`. Click a flag again to select its current value.
3. For example, enter `--threads 4 --print-time 30` for XMRig. Omit the program name. Configure algorithm, runtime, wallet, pool, password, GPU selection and OC in their own fields. Click **完成设置** (Done) and save the sheet.
4. Review the values loaded from an existing sheet before adding options. **重置命令行** (Reset arguments) clears only that leg’s options.

### Single mining with OneZeroMiner 1.8.9

Package and upload the [OneZeroMiner 1.0.0 adapter](../scripts/MINER-ADAPTERS.en.md). Under **矿工软件库 → 登记软件包**, register the original archive for Windows or Linux. Open **管理绑定** to verify the platform and executable. Select the local binding and choose one algorithm. For PEARL, use `pearlhash` with a compatible Stratum pool. This adapter cannot use a native `pearl://` address.

Try an empty arguments box first. Verify that Agent 0.9.13 or later reports script support. Custom options require Agent 0.9.14 or later with the matching capability. Choose from **当前算法支持的参数** or enter `--stats-interval 30 --hashrate-avg 10`. For multi-GPU values, follow the miner’s device order. Use `*` to keep a default for one position. Review the allowed options whenever you change algorithms.

## 4. Verify on one device

The quick-start Agent runs in dry-run mode. For a real run, use an authorized, managed installation with Agent 0.9.7 or later. Check that the Agent reports the script capability after its next heartbeat. Managed mining and miner downloads must be enabled, with protected directories for packages and runtime files. See [Agent setup](../agent/README.md).

Apply the new sheet to one compatible device. Check the sheet name, verified process, fresh statistics and miner log. Let several samples arrive before comparing hashrate. Pool acceptance is a separate check. If the test fails, review the reason and restore the previous sheet before expanding to other devices.

## Dual mining with the SRBMiner script

Create a new sheet and choose **脚本 · SRBMiner** as the primary miner. Set the version, algorithm, wallet and pool, then enable the second miner. Use Agent 0.9.8 or later and check for the `managed_mining.flight_scripts.srb_dual.v1` capability.

| Mode | Before saving |
| --- | --- |
| Integrated, one process | Match the script, source, version and platform. Choose an algorithm pair offered by the editor and check both wallet and pool selections. |
| Independent second miner | Both miners need a common platform. If both use GPUs, use SRBMiner with GPU selection on both sides and supply two non-overlapping sets of GPU indices. |

Save a new sheet and apply it to one compatible device. Check both sets of statistics, the process or algorithm names, and the logs. Keep the original sheet available for recovery.

## Other examples

- **SRBMiner-MULTI.** With 3.9.9, choose `pearlhash` for the Pearl K1 and pool keepalive options, or `randomx` for CPU settings. Enter each switch once in the arguments box.
- **Pearl Miner.** Version 2.4.10 offers `pearlhash`, `quantus`, `proxima` and `tenrai`. Proxima uses the native `pearl://` scheme. Tenrai requires `stratum+tls://` or `stratum+ssl://`.
- **XMRig.** Choose `rx/0`, `rx/wow` or `rx/arq` for the corresponding coin. Check thread count and large-page settings on the target OS.

If a version is missing, check the script revision, available platform archives and the catalog refresh status. When a release changes its executable, startup protocol or telemetry format, validate the adapter before reusing it. See the [adapter reference](../scripts/MINER-ADAPTERS.en.md) for packaging and offline sample checks.
