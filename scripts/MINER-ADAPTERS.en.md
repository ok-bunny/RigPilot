# Flight scripts for Windows and Ubuntu

[简体中文](MINER-ADAPTERS.md) · [Getting started](../docs/getting-started.md) · [Build an Agent](../deploy/BUILD-AND-TEST-GATES.md)

Each leg of a flight sheet pairs a miner release with a pool, a wallet and one algorithm. A flight script describes how the Agent launches the executable and reads its statistics. Separate script and miner versions let you use a single script with several compatible releases.

Use Controller **0.9.5** and Agent **0.9.15** for the **1.1.0** examples below. After updating an Agent, wait for its heartbeat and verify that the controller shows the required script capability before applying a sheet.

## Build a script ZIP

Run these commands from the repository root in the controller's Python environment. On Windows, replace `python3` with `python.exe`. Each command creates one new ZIP and refuses to overwrite an existing file.

```sh
python3 -m scripts.pack_miner_script scripts/miner-scripts/srbminer --output srbminer-scripts-1.1.0.zip
python3 -m scripts.pack_miner_script scripts/miner-scripts/pearlminer --output pearlminer-scripts-1.1.0.zip
python3 -m scripts.pack_miner_script scripts/miner-scripts/xmrig --output xmrig-scripts-1.1.0.zip
python3 -m scripts.pack_miner_script scripts/miner-scripts/onezerominer --output onezerominer-scripts-1.0.0.zip
```

Only the four adapter files go in the ZIP. The miner executable stays in the original upstream archive. To check a mapping offline, provide your own sanitized input using `--sample` together with `--platform`, `--release` and `--algorithm`. Check the reported algorithm, unit and shares before trying a different miner release.

## Select a version in the controller

1. As an administrator, open **矿工软件库** (Miner library) and choose **上传或更新脚本** (Upload or update script). Upload the ZIP for the software you plan to use.
2. Open **飞行表** (Flight sheets) and create a new sheet. Select the miner prefixed with **脚本** (Script).
3. Under **矿工版本 / 软件包**, select the release and platform. **官方** marks stable GitHub releases. **测试** marks GitHub prereleases and uploaded packages, including custom builds. The origin distinguishes a local file from a GitHub release with the same version.
4. Choose a single supported algorithm. Check the wallet currency, pool protocol and worker, then review **矿工参数** (Miner options). The menu filters choices by release and platform.
5. Save the new sheet. For a GitHub selection, the controller fetches and checks matching platform archives on demand. The controller needs upstream access for the first download. Existing verified files can be reused.
6. Review device eligibility, apply the new sheet to one intended device, then check the running process and fresh statistics. **Saving changes to a sheet already in use can synchronize its settings to devices.**

For a custom build, use **登记软件包** (Register package) to upload a Windows x64 ZIP or Linux x86_64 tar.gz and record the correct release. Under **管理绑定** (Manage bindings), match it to the script and platform. The controller keeps the archive and executable digests separate from the script digest. Generic scripts also use manual binding.

## Choose compatible settings

| Script | Options and limits |
| --- | --- |
| [SRBMiner-MULTI](miner-scripts/srbminer/) | Available CPU and GPU algorithms depend on the release. Pearl K1 applies only to compatible PearlHash builds. Enter `--pearl-k1` once in the arguments box. Keepalive depends on pool support. |
| [Pearl Miner](miner-scripts/pearlminer/) | The 2.4.10 example includes PearlHash, Quantus, Proxima and Tenrai. Check the protocol. Proxima uses native Pearl addressing, Tenrai requires TLS and the Linux example selects `miner-cuda12`. |
| [XMRig](miner-scripts/xmrig/) | Select `rx/0`, `rx/wow` or `rx/arq`. Leave CPU threads blank for automatic selection. Huge pages must already be available on the host. |
| [OneZeroMiner](miner-scripts/onezerominer/) | Use the 1.0.0 adapter with locally bound 1.8.9 archives. Choose one of six algorithms. See [examples](../docs/flight-sheets.md). |

For SRBMiner script dual mining, use Agent 0.9.8 or later with the dual capability. Follow the [process and GPU rules](../docs/flight-sheets.md). Use a compatible built-in mode for WSL or miner-managed overclocking. Extra arguments undergo validation. Configure the pool, wallet, API, device selection and OC through their managed fields. Accepted syntax alone does not guarantee that a specific miner build implements an option.

## Maintain an adapter

The bundle contains `h-manifest.conf` for metadata and platform entry points, `h-config.py` for supported coins and resource types, `h-run.py` for launch parameters, and `h-stats.py` for statistics. The restricted interpreter accepts only a small set of expressions. Imports, general function calls, loops and filesystem access are unavailable. External shell scripts are unsupported.

Keep each file within 4 KiB, combined source within 8 KiB and the ZIP within 64 KiB. One script can declare up to 16 algorithms. Increment `script_version` when changing the bundle and retest every existing binding. Uploading a script leaves device upgrades and existing runs untouched. Apply a compatible sheet to start using its new rules.

A release change can reuse the adapter if entry points, arguments and statistics remain compatible. Changes within the supported script format can ship as a new script ZIP. A new launch or telemetry protocol, or additional privileges, requires reviewed changes to the trusted application code.
