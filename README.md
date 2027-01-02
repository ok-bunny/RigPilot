<p align="center"><img src="server/static/favicon.svg" width="62" height="62" alt=""></p>

<h1 align="center">RigPilot</h1>

<p align="center"><strong>Self-hosted monitoring and control for Windows and Ubuntu mining rigs</strong></p>
<p align="center">
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="docs/getting-started.md">Quick start</a> ·
  <a href="docs/flight-sheets.md">Flight sheet tutorial</a> ·
  <a href="CHANGELOG.md#english">What's new</a>
</p>

RigPilot brings Windows and Ubuntu rigs into one self-hosted dashboard. You can save a flight sheet, check which machines can run it and verify the result on one GPU at a time. Start with the fleet chart, locate a drop in hashrate, then open a rig to compare power, temperature and reported shares. Each machine runs an Agent that connects out to the controller you host.

![Dashboard showing fleet hashrate, a market quote and estimated returns from synthetic data](docs/overview.png)

*The dashboard is in Simplified Chinese. The English guides include the Chinese button labels. Screenshots use simulated readings and illustrative settings.*

## Start with one device

You can try the dashboard and send a heartbeat on one computer with Docker Compose v2 and Python 3.12. A GPU, wallet and miner are optional for this exercise.

```sh
git clone https://github.com/ok-bunny/RigPilot.git
cd RigPilot
```

1. Copy [`.env.example`](.env.example) to `.env` and set a unique `RIGPILOT_ADMIN_PASSWORD` before the first start.
2. Run `docker compose up -d --build`. Open the [local dashboard](http://127.0.0.1:8080/) and sign in.
3. Follow the [Ubuntu and Windows enrollment guide](docs/getting-started.md) to register a device in dry-run mode. Look for a recent heartbeat under **设备** (Devices).

## Pick the miner, version and algorithm

A **flight sheet** is a saved configuration for a miner, algorithm, payout address and pool. Choose a supported release from GitHub directly in the editor or bind your own package. The controller verifies the selected package before use. An uploaded build and a GitHub release can share a version number without sharing a configuration.

![The flight sheet editor showing a GitHub release, algorithm, wallet and compatibility check](docs/script-editor.png)

| Adapter | Example choices | What to check |
| --- | --- | --- |
| [SRBMiner-MULTI](scripts/miner-scripts/srbminer/) | PearlHash, KawPow, RandomX | CPU and GPU options depend on the algorithm. |
| [Pearl Miner](scripts/miner-scripts/pearlminer/) | PearlHash, Quantus, Proxima, Tenrai | Each release supports a different subset of algorithms and pool protocols. |
| [XMRig](scripts/miner-scripts/xmrig/) | `rx/0`, `rx/wow`, `rx/arq` | Choose the matching coin and CPU settings. |
| [OneZeroMiner](scripts/miner-scripts/onezerominer/) | PearlHash, QHash, Quantus and three more | Bind a local 1.8.9 package for single mining. Use Stratum for PEARL. |

**官方** marks a stable GitHub release. **测试** covers GitHub prereleases and locally supplied builds. With SRBMiner as the primary miner, you can pair two algorithms in one process or start an independent second miner. The same adapter can serve multiple compatible versions on both platforms.

[Build a script ZIP, create a sheet and verify one rig →](docs/flight-sheets.md)

## Monitor and tune

| Fleet | Rig | GPU |
| :---: | :---: | :---: |
| [![Mobile fleet cards with the selected flight sheet](docs/mobile-fleet.png)](docs/mobile-fleet.png) | [![Rig details and 24-hour hashrate](docs/mobile-rig.png)](docs/mobile-rig.png) | [![Per-GPU settings and change preview](docs/mobile-oc.png)](docs/mobile-oc.png) |
| Distinguish an idle rig from a missed heartbeat. | Compare the 24-hour curve with individual GPU readings. | Preview changes before applying a template or a per-card setting. |

- **GPU monitoring.** Use the [desktop GPU view](docs/rig-details.png) to compare hashrate, temperature, power and fan speed. Power readings cover the reporting GPUs only.
- **NVIDIA tuning.** Compare a requested power limit with the driver limit, enforced limit and measured draw under **OC 设置 → 运行记录**. Optional policies include delayed offsets and temperature-based fan control. Availability depends on the hardware, driver and local permissions.
- **Workload.** Start from a saved settlement time, review [work by device or owner](docs/workload.png) and estimate a weighted allocation. The PEARL calculator displays the fee and estimated net PRL, USD and CNY. Pool settlements can differ.

## In this update

- **Flight sheets.** [Set the Worker and edit options](docs/flight-sheets.md). Click a common flag to insert an editable value. Switching wallets refreshes the saved pools for that coin.
- **OneZeroMiner.** [Package the adapter](scripts/MINER-ADAPTERS.en.md), bind a 1.8.9 archive for the target platform and select one of six algorithms.
- **After moving a GPU.** [Check OC status](docs/getting-started.md). Match the card by its hardware UUID and check sustained readings against the enforced power limit.

## Components and upgrades

| Component | What this repository provides |
| --- | --- |
| [Controller 0.9.5](server/__init__.py) | FastAPI, SQLite and the web UI. [Compose](docker-compose.yml) binds to loopback by default and keeps state in a named volume. |
| [Agent 0.9.15](agent/README.md) | Outbound enrollment, telemetry and managed operations. See [Windows packaging](deploy/windows/README-Windows.md) and [Linux packaging](deploy/linux/README.md). |
| [Bootstrap v2](deploy/BOOTSTRAP-V2.md) | Launcher, updater and local maintenance tools. An update is confirmed after two authenticated heartbeats from the same replacement process. |
| [Adapter scripts](scripts/MINER-ADAPTERS.en.md) | SRBMiner, Pearl Miner and XMRig use 1.1.0. OneZeroMiner uses 1.0.0 and needs Agent 0.9.14 or later for custom options. |
| [RigPilotOS 0.2.20](deploy/appliance/README.md) | An optional wired Ubuntu 24.04 amd64 image recipe. Supply the required inputs before building. |

Start with the [upgrade checklist](docs/getting-started.md#upgrade-an-existing-installation) if your devices are already enrolled. This is a source distribution. Supply your own deployment settings and miner binaries. Keep private configuration, credentials, device identities and wallet recovery material outside the repository.
