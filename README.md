<p align="center"><img src="server/static/favicon.svg" width="68" height="68" alt=""></p>

<h1 align="center">RigPilot</h1>

<p align="center"><strong>Self-hosted monitoring and management for Windows and Ubuntu mining rigs</strong></p>
<p align="center">
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="docs/getting-started.md">Quick start</a> ·
  <a href="docs/getting-started.zh-CN.md">中文教程</a> ·
  <a href="CHANGELOG.md#english">What changed</a> ·
  <a href="agent/README.md">Agent guide</a>
</p>

RigPilot lets you follow a drop in fleet hashrate down to a single rig or GPU. Each rig runs an Agent that connects to a controller you host. Open the dashboard on a desktop or phone to see what is online, what is mining, and when each machine last reported.

![Overview with fleet totals, spot prices and hashrate history](docs/overview.png)

*The dashboard uses Simplified Chinese. Screenshots use simulated data and may show earlier layouts. The numbers illustrate the interface and are not performance benchmarks or tuning recommendations.*

## December update

If SRBMiner restarts itself, the Agent can now verify the replacement process and resume reporting hashrate. The dashboard adds a Gate spot quote and a PEARL estimate by workload owner. On desktop and mobile, the eye button lets you reveal or hide addresses while reviewing devices.

[Read the update notes](CHANGELOG.md#english) · [Set up a second connection](docs/getting-started.md#optional-connection-settings)

## Try it with one rig

You can verify a heartbeat on the same computer as the controller. You only need Git, Docker Compose v2 and Python 3.12 for this walkthrough. A GPU, miner, pool and wallet are optional.

1. Clone the repository and open the project directory.

   ```sh
   git clone https://github.com/ok-bunny/RigPilot.git
   cd RigPilot
   ```

2. Copy [`.env.example`](.env.example) to a new `.env` file. Set a unique `RIGPILOT_ADMIN_PASSWORD` before the first start.
3. Run `docker compose up -d --build` and open the [local dashboard](http://127.0.0.1:8080/). Sign in and select **接入设备** to enroll a device.

**[Continue with Ubuntu Bash or Windows PowerShell →](docs/getting-started.md)** The guide walks through Agent setup, a single-use enrollment code, the first heartbeat and HTTPS for a second machine. The sample uses dry-run mode. It still registers a real device identity with your controller.

## From fleet to GPU

On **总览** (Overview), switch between 1, 6 and 24 hours. Compare the latest sample with the average, low and high for that interval. For a fair efficiency comparison, choose a coin and algorithm. GPU power covers the reporting cards only and excludes the rest of the host.

| Fleet | Rig detail | Single-GPU settings |
| :---: | :---: | :---: |
| [![Filter rigs by mining state on a phone](docs/mobile-fleet.png)](docs/mobile-fleet.png) | [![A rig's history above its GPU readings](docs/mobile-rig.png)](docs/mobile-rig.png) | [![Saved and proposed settings with one change highlighted](docs/mobile-oc.png)](docs/mobile-oc.png) |
| Filter by mining state or switch to the full table. | Read the 24-hour curve first, then compare individual cards. | Check the saved and proposed values before applying a change. |

In **设备 → 显卡** (Devices → GPUs), the [desktop view](docs/rig-details.png) shows hashrate, efficiency, temperature, power and fan speed together. Missing telemetry stays unavailable. Tuning depends on the NVIDIA hardware, driver, Agent configuration and your role.

## Configure and review

A **flight sheet** records a coin, algorithm, miner version, public payout address and pool. Review the sheet and its assigned device count before applying it. Changing a saved pool leaves existing sheets intact. Editing an assigned sheet can affect the rigs using it.

![Three flight sheets showing the miner version, wallet, pool endpoint and assigned rigs](docs/flight-sheets.png)

<details>
<summary><strong>Workload and allocation by rig or owner</strong></summary>

Choose an interval and coin weights in **工作量** (Workload). Check the raw work, weighted share and estimated allocation for each rig or owner group. The calculation uses reported samples and the amount you enter. Actual payouts are determined by the pool.

![Workload totals and distribution across simulated rigs](docs/workload.png)
</details>

## What you run

| Component | Source and setup |
| --- | --- |
| [Controller 0.8.80](server/__init__.py) | FastAPI, SQLite and the web interface. The [Compose configuration](docker-compose.yml) binds to loopback by default and keeps state in a named volume. |
| [Agent 0.8.70](agent/version.py) | Outbound enrollment, inventory and heartbeats. Start from the [source guide](agent/README.md), or see [Windows packaging](deploy/windows/README-Windows.md) and [Ubuntu packaging](deploy/linux/README.md). |
| [RigPilotOS 0.2.16](deploy/appliance/README.md) | Optional Ubuntu 24.04 amd64 image recipe with wired first boot. The build guide lists the required inputs and disk precautions. |

This repository distributes source and build instructions. Bring your own controller URL, enrollment codes and miner packages. Keep device identity files, passwords and wallet recovery material private. Use viewer access for monitoring and grant operator or administrator access only where needed.
