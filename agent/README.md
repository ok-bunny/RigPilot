# RigPilot Agent 0.9.15

[Quick start](../docs/getting-started.md) · [中文入门](../docs/getting-started.zh-CN.md) · [Build guide](../deploy/BUILD-AND-TEST-GATES.md)

The Windows and Linux Agent enrolls once, reports host health over outbound
HTTPS and accepts a fixed set of commands. A local policy determines which
actions are available. The example configuration disables host power actions,
managed mining, software downloads, GPU tuning and Agent updates.

For a new installation, start with the [setup guide](../docs/getting-started.md).
For an existing device, check the [Bootstrap v2 requirements](#agent-updates-and-bootstrap-v2)
first. See [flight sheets](#flight-sheets-and-gpu-oc) for software packages and
[OC manager](#oc-manager-windows-and-linux) for per-card tuning and verification.

XMRig, SRBMiner-MULTI and Pearl Miner have built-in managers. Registered
flight scripts run through a restricted interpreter. A script can describe
a launch plan and the statistics format. It cannot import modules, supply
arbitrary executable paths or invoke a shell. The operator controls miner
restarts and GPU selection.

## Install and run

### Windows portable release

The supported Windows x64 distribution is the current
`RigPilotAgent-X.Y.Z-Windows-x64-Portable.zip`. Run `Install-Autostart.bat` as an
administrator. First enrollment uses a controller-generated one-time
token. The reviewed files, identity and configuration are migrated to
`C:\ProgramData\RigPilotAgentPortable` and a SYSTEM startup task is installed.
Use the registration application for a new installation only. On an enrolled
machine, preserve the existing identity and use the update method below.
See [`../deploy/windows/README-Windows.md`](../deploy/windows/README-Windows.md).

### Ubuntu full installation

For a new x86-64 host, build the [Ubuntu full archive](../deploy/linux/README.md),
verify its checksum against your build record and run the installer from the
extracted directory. The systemd installation keeps its configuration under
`/etc/rigpilot-agent` and device state under `/var/lib/rigpilot-agent`.
The smaller OnlineUpdate archive requires an existing managed installation.
Before assigning a flight sheet, check the reported version and recent
heartbeats in the controller.

### Source installation

Use Python 3.10 or newer from the repository root. After enrollment,
the token is no longer needed. The state file stores the agent ID, high-entropy
secret, and a bounded command-result cache. It is written atomically and set to
mode `0600` on POSIX. Protect the file with an appropriate Windows ACL when
running on Windows.

A new Agent first requires the controller to advertise
`enrollment_protocol=rigpilot.enrollment.v2` from `GET /api/health`. Upgrade the
controller first. There is no silent fallback to the legacy enrollment protocol.
An already-enrolled Agent keeps its identity and does not need to enroll again.
Before `POST /api/agent/enroll`, the Agent persists a private journal next to the
state file (`.<state filename>.enrollment-pending`) that records the original
attempt identity. If the reply is lost or the state cannot be saved, re-run with
the same configuration and data directory. The pending proof resumes the
same attempt. If the first request never reached the controller, supply the
original token when prompted. A different token cannot replace a pending attempt.
Do not delete or recreate the journal on an unknown outcome. A
definite `enrollment_not_created` rejection that matches this attempt lets the
Agent clear the rejected pending attempt so you can retry with a valid token.
Protect the journal like the state file. Raw enrollment tokens are not stored in
it.

Use `--once` for a single heartbeat. **`--dry-run` still enrolls, writes
identity state, sends telemetry and reports command results.** Point it at an
isolated test controller and use a separate data directory. Service restarts,
flight-sheet writes, host power actions and GPU adjustments are suppressed.

Production URLs must use HTTPS. Certificate verification is mandatory.
Use `ca_bundle` to specify a private CA file. Plain HTTP is accepted only for a
loopback server, unless `allow_insecure_http` is explicitly enabled for a
development environment.

## Controller selection

Supply your own controller HTTPS URL in the installer or as `server_url`
in the source configuration. The public source ships with an empty list
of trusted origins. For optional automatic enrollment selection, outage
recovery and manual switching, see [controller nodes](CONTROLLER-NODES.md).

## Recovering an oversized legacy state file

Older Agents could save more than 64 MiB of command history with a high
`command_history_limit`. If an existing installation fails to read such a file,
stop its Agent and keep it offline throughout recovery. Use a build containing
`--recover-state-history`, the existing configuration and the account that owns
the state file. On Linux the source must be a regular private file (mode 0600).

From the source root on Linux, run

```sh
python3 -m agent --config /etc/rigpilot-agent/config.json --recover-state-history
```

From the extracted full package on Windows, run the following in PowerShell,
substituting the existing installation's config path when it differs

```powershell
.\RigPilotAgent.exe --config "$env:ProgramData\RigPilotAgentPortable\data\config.json" --recover-state-history
```

This offline command reads the older Agent's compact JSON format, keeps the
enrollment identity, heartbeat interval and workload counters, and retains the
newest command results that fit both limits. It validates the result with the
normal state reader and creates a private sibling named `<state_file>.recovered`.
The original remains in place. An existing recovered file, malformed state,
changed source, or unsupported input produces an error. The legacy scan is
bounded to 2 GiB, 10,000 entries and 256 KiB per entry.

After a successful exit, verify the printed path and retained count. Keep both
files inside the protected installation directory. With the Agent still stopped,
replace the configured state file atomically with its verified sibling using a
same-directory rename/replace operation. Preserve the Agent account's access.
Start the Agent normally and confirm its existing device receives an authenticated
heartbeat under the same ID. If recovery fails, retain the original for local
review. Both files contain the device secret.

## Server protocol

- `POST /api/agent/enroll` with the one-time token and host identity, only after
  the `GET /api/health` enrollment-protocol check above. The pending journal
  makes an interrupted attempt resumable with the same identity.
- `POST /api/agent/heartbeat` with `X-Agent-ID` and `Authorization: Bearer ...`.
- `POST /api/agent/commands/{id}/result` with the same authentication headers.
- `GET /api/agent/miner-packages/{id}/download` with the same authentication
  headers for packages uploaded to this controller.
- `GET /api/agent/updates/{command-id}/download` for a single, explicitly
  targeted platform update archive. Redirects and cross-origin URLs are rejected.

The high-entropy bearer credential is protected by verified TLS. This design lets
the server store a one-way hash of the credential. Secrets and enrollment tokens
are never included in logs.

The Agent validates each `{id, action, payload}` object against its action
schema. The following commands illustrate the accepted payloads.

- `collect_diagnostics` takes `{}`.
- `collect_miner_logs` takes `{}` and returns bounded, sanitized lines written in the
  fixed managed-miner runtime during the most recent 60 seconds.
- `stop_mining` takes `{}` and idempotently stops only the managed process whose PID,
  executable, creation time, and recorded argument fingerprint still match the Agent-owned record.
- `restart_mining` takes `{}` and reloads, validates, and starts the last active managed
  flight sheet after safely stopping its current process.
- `remove_flight_sheet` takes `{}` and stops only the verified RigPilot-owned miner,
  then removes only the configured local active-flight-sheet file. It never accepts
  a caller-provided path and rejects links/reparse points.
- `scan_mining_residue.v1` takes `{}` and performs a non-destructive scan of only the
  fixed RigPilot process records and returns a secret-free SHA-256 scan
  fingerprint plus exact or ambiguous findings.
- For `cleanup_mining_residue.v1`, legacy Agents accept
  `{"scan_fingerprint": "<sha256>"}`. Selective Agents accept that fingerprint
  plus `targets` containing fixed roles and their scan-returned
  `target_fingerprint`, and independent `reset_srbminer_oc` /
  `reset_nvml_oc` booleans. Schema-v3 Agents can also return one
  `manual_candidates` entry for an ambiguous role after a complete scan found
  either one live same-name process at the trusted recorded executable path,
  or one Linux process group with a unique leader where every same-path
  same-name member shares that leader's SID/PGID and is its verified descendant.
  Selecting it requires the returned `candidate_fingerprint` in that target.
  The Agent immediately repeats the complete scan, requires the global,
  target, and optional candidate fingerprints to match, and rechecks
  PID/path/create-time/current-argv (and every selected group member) immediately
  before termination. It removes the unchanged record only after another
  complete scan proves the selected process group did not respawn. It never
  kills by an old PID or executable name.
- `restart_service` accepts `{"service": "name-from-local-allowlist"}`.
- `reboot` takes `{}` and requires local `allow_reboot` permission.
- `shutdown` takes `{}` and requires local `allow_shutdown` permission.
- `apply_flight_sheet` requires `flight_sheet_id`, `name`, `worker_name`,
  `primary` and nullable `secondary` fields. Optional fields include
  `secondary_mode`, `runtime_fingerprint`, legacy SRBMiner `gpu_oc` and the
  managed `oc_plan`. Each leg contains a public wallet, pool URL, structured
  algorithm/options, selected GPU indices, package metadata, and `miner_type`.
  `xmrig`, `srbminer` and `pearlminer` select a built-in manager. The `imported`
  type requires a registered script. SRBMiner can also use the [dual script modes](../docs/flight-sheets.md).
  An absent or null `miner_type` keeps the local-supervisor protocol. Managed
  requests still carry a compatibility profile field on the wire, but the Web
  UI does not ask for it and the Agent does not apply the legacy profile
  allowlist to managed miners.
- `apply_gpu_profile` accepts NVIDIA NVML values for power limit, core clock
  offset, locked core clock, memory clock offset, locked memory clock, and fan.
  Local enablement and hard bounds are checked before vendor-driver limits
- `agent_update.v1` requires a `release_id`, a strictly newer `X.Y.Z`
  version, controller-computed `sha256`, byte `size`, and the command-bound
  relative download URL. It is advertised only when `allow_agent_updates=true`
  and the frozen Agent runs in a protected managed installation under the
  Windows portable root `%ProgramData%\RigPilotAgentPortable` with its installed ACL,
  or the fixed Linux root systemd installation.

## Agent updates and Bootstrap v2

Upgrade the controller first. An installed Agent needs a verified Bootstrap v2
launcher and updater pair before the controller can offer online updates to
0.9.x. For a registered device with older helpers, use the matching
[local maintenance kit](../deploy/BUILD-AND-TEST-GATES.md#bootstrap-v2-maintenance).
Run preflight first and review the [maintenance procedure in Chinese](../deploy/BOOTSTRAP-V2.md).
A normal online update leaves the installed helpers in place.

The public source pins the exact bytes of both helper scripts for each
platform in [bootstrap_pairs.py](bootstrap_pairs.py). Preserve LF line
endings and check the files after packaging. If you maintain a custom build,
review each pair before recording its digests. Keep the trusted pairs that
are still installed on your devices. A mismatch blocks automatic activation.

Online updates use an exact manifest-bound platform archive, authenticated same-origin
streaming, size/SHA-256 verification, safe extraction, and immutable version
slots. A fixed updater from the currently trusted installation waits for the
staging result to reach the controller, switches the active pointer, and starts
the replacement without replacing its stored identity. The candidate startup
deadline is separate from the confirmation window. Both authenticated
heartbeats must come from the same replacement process. Failure rolls back the
pointer, restarts the prior Agent, and reports a terminal failure. A running
managed miner is stopped immediately before activation and its prior running state is stored
under the protected portable data root. The replacement restores the original
flight sheet after it reconnects. Staging failure or rollback restores it with
the previous Agent. Legacy/unknown process records still fail closed. Trust in
this release is controller TLS + Agent authentication + the server-computed
archive SHA-256 and per-file manifest hashes. Asymmetric code signing is not yet
implemented. Source and obsolete Windows installed-app Agents do not advertise this capability.
If the update command is unavailable, check device readiness and the local
installation type before attempting maintenance.

Linux service and power actions use `systemctl`. Windows service actions use
`sc.exe`. Power actions resolve `%SystemRoot%\System32\shutdown.exe` directly,
then request a fixed 10-second forced reboot/shutdown so the Agent can report
the accepted task before Windows exits. Every process is executed as an
argument vector with `shell=False`. A fresh Windows portable autostart configuration
enables both local power switches because its scheduled task runs as SYSTEM.
Source configurations continue to default both switches off.

## Flight sheets and GPU OC

`flight_sheet_file` enables flight-sheet writes. It remains disabled when null.
For the 0.5.3+ managed workflow, `managed_mining_enabled` must be true and
`managed_miner_runtime_dir`, `miner_packages_dir`, and
`allow_miner_downloads=true` must be configured locally. Managed miners do
not depend on `miner_profile_allowlist` or an external `miner_service`.

The controller discovers verified official releases for each miner and exposes
Windows/Linux x64 availability in the flight-sheet editor. The selected version
is encoded in a deterministic built-in package ID. XMRig, SRBMiner-MULTI, and
Pearl Miner use the authenticated controller package flow.

Miner package download is separately disabled by default. To enable it, set
`allow_miner_downloads` and a data-only `miner_packages_dir`. Packages uploaded
to the enrolled controller are fetched only from its fixed authenticated Agent
endpoint. Legacy external URLs remain supported, but require an exact
`miner_download_host_allowlist` entry. Package SHA-256 metadata remains optional
for legacy unbound records. Whenever a digest is present, the Agent enforces it
against the downloaded bytes before extraction. External metadata uses an HTTPS URL
(plain HTTP is accepted only for loopback) and a `zip` or `tar.gz` archive type.
Agent credentials are never attached to external URLs.
A total download deadline and downloaded/expanded size limits are enforced.
Redirects, path traversal, Windows ambiguous paths, links, special files, and
duplicate archive paths are rejected. Installation is an atomic directory move,
and cached content is re-hashed before reuse.

Downloaded content is never executed unless `managed_mining_enabled` is true
and `managed_miner_runtime_dir` is configured. Built-in managed legs require a package ID
in the exact `builtin-*` or isolated `test-*` namespace declared by the selected
trusted adapter. Descriptors carrying the retired `hiveos_custom` field or a
`hiveos-*` package ID are rejected explicitly.
For built-in miners, the Agent scans the verified package without
following links and accepts one exact official executable name. It allocates API ports and log/config paths locally and starts
an argument vector with `shell=False`. A previous miner is stopped only after
PID, executable path, process creation time, and recorded argument fingerprint
all match its private local record.

All managed mining legs use the same versioned execution route. The three
built-in adapters keep their own verified launch and telemetry handlers. For
[registered flight scripts](../scripts/MINER-ADAPTERS.en.md), the Agent checks
the original archive and executable digests before running a native process.
The same script set can describe multiple releases, algorithms and platforms.
The bounded interpreter reconstructs configuration, launch and telemetry plans
without executing vendor shell scripts or granting file, network or process APIs.
See [compatible settings](../scripts/MINER-ADAPTERS.en.md#choose-compatible-settings)
or the [Chinese parameter reference](../scripts/MINER-PRESET-OPTIONS.md). Choose one algorithm per leg.
The new 1.1.0 scripts and GitHub release selection require Agent 0.9.7 with
`managed_mining.flight_scripts.v2` and the original v1 capability.
The Agent verifies an independently selected build even if a local upload
and an upstream release share a version string. Existing local v1 snapshots
retain their original identity and download checks.

The v8 process record contains a PID, creation time and fingerprints of the
executable and arguments. Legacy descriptions cannot start a new process. The identity checks
needed to stop a previously managed process are preserved.

Native SRBMiner discovery, OC reset and mining use separate writable runs
copied from the SHA-attested package. Each run receives an exclusive directory.
Starting does not overwrite an old run or require every Windows process to be
readable. Prepared leases and committed process records retain their runs.
Confirmed completion disposes only the identity-bound run. Uncertain old data
and legacy slots remain untouched. Failed or interrupted cleanup is retained
for review, and insufficient actual disk space reports the required and
available bytes.

### Built-in miner behavior

The built-in XMRig adapter uses XMR/RandomX. Set `cpu_threads` to choose the
thread count or leave it empty for automatic selection. In integrated dual
mode the Agent passes both algorithms to one SRBMiner process. Both legs
must use the same miner type and package version. Independent dual mode
validates both processes and checks for conflicting GPU assignments.

SRBMiner GPU flight sheets
may carry model rules such as `5080`, `5070`, and `5060 Ti` for core offset,
locked core clock, memory offset, locked memory clock, and power settings. Before
launch the Agent reads SRBMiner `--list-devices`, filters integrated and
algorithm-incompatible GPUs, then expands each rule to every selected card with
that model. Cards without a matching rule keep default OC values and continue
mining. Rules for absent models are ignored. Ambiguous or overlapping rules fail
closed. Matched values are emitted directly as the
official `--gpu-coffset0/1`, `--gpu-cclock0/1`, `--gpu-moffset0/1`,
`--gpu-mclock0/1`, and `--gpu-plimit0/1` arguments. Algorithm slot A0 uses the
`0` suffix and A1 uses `1`. Offset and lock are independent and may be supplied
together. All model rows must use the same set of controls. Zero/default
placeholders keep comma-separated values aligned for unmatched cards. When local
GPU OC policy is enabled in legacy mode, an SRBMiner GPU launch asks the miner to restore
NVIDIA defaults, including a launch whose active flight sheet contains no OC.
The reset is intentionally repeated on later restarts so a failed or interrupted
earlier transition cannot leave a power/clock limit hidden behind a saved no-OC
sheet. Selected flight settings are applied only after that reset.
In the legacy OC mode, starting an SRBMiner GPU flight clears a standalone
NVML profile first, including when that flight declares no OC. CPU-only
SRBMiner and XMRig flights leave an unrelated standalone GPU profile alone.
Legacy `miner_profile_allowlist`, `flight_sheet_extra_key_allowlist`, and
`miner_service` behavior remains available only when `miner_type` is absent or
null. For native execution of an uploaded original, register a compatible
flight script and bind it to the verified archive and platform.

The built-in flight editor accepts `extra_config.extra_args` for XMRig, SRBMiner and
Pearl Miner as up to 4096 characters of editable text. Quotes group literal
arguments. Windows backslashes and multiline whitespace are preserved without
shell expansion. Scripts also validate the options for the selected miner,
algorithm and resource type. Parameters that
control generated pool/wallet/worker, devices, API, private configuration/log
paths or managed OC must use the structured flight fields. Invalid quotes,
controls or conflicting flags fail before an existing miner is stopped.
Empty text clears the arguments. Independent jobs each use their own text.
Integrated SRB has one process and appends primary then secondary arguments,
with the upstream flags' process/per-algorithm meaning unchanged.
For example, SRBMiner 3.7.2 supports `--pearl-k1` or `--pearl-k1 0,2`.
This kernel selector leaves managed GPU selection unchanged.
Nonempty native extra arguments require Agent 0.8.31 and
`managed_mining.extra_args.v1` before dispatch.

Seine, lolMiner and ForgeMiner are retired. Historical flight and process identities
remain readable, and exact owned old processes may be stopped or replaced using
the existing PID, creation-time and argv proofs. Their adapters, downloads,
launch handlers and telemetry are absent. Old records are never converted into
another miner or restarted automatically.

On Linux, the Agent also reports a bounded CPU model in `metrics.cpu.model`
(with the same value retained as `inventory.processor`) and the already-existing
physical memory size in `metrics.memory.total_bytes`.  This avoids relying on
`platform.processor()`, which is commonly empty on Ubuntu.

New Linux system Agents may additionally advertise
`remote_access.ssh_manage.v1`. An administrator can then enable or disable the
fixed local `ssh.service` on port 22 from the device detail page. This action
uses RigPilot's fixed policy for connections from approved private networks
to the existing `user` account. It forbids direct root login. If
`openssh-server` is absent the command fails with local installation guidance.
The SSH action never runs a package manager. The host firewall
and router/NAT configuration remain the administrator's responsibility.

Each heartbeat includes `inventory.mining_status` when the Agent runs with its
normal configuration. The Agent queries local XMRig and SRBMiner statistics
over loopback with bounded timeouts and response sizes. Some SRBMiner
releases bind a wildcard listener. For those builds the Agent verifies the
listener owner and the local connection before accepting statistics. An
eligible Linux build can use a verified direct child process. Restrict
inbound traffic to the miner's API port at the host firewall.
Pearl Miner statistics come from a fresh log associated with the running
process. Share counts and rates are reported without exposing the raw API
response, executable path, wallet or pool password. A legacy local
supervisor may still atomically write the limited JSON configured by
`miner_status_file`. Legacy service checks continue to use argument-vector
`sc.exe` / `systemctl` calls with `shell=False`.

SRBMiner can restart itself with the same PID or a new one. The Agent stores
a SHA-256 fingerprint of the launch arguments and the loopback API port. It
keeps the arguments themselves out of the process record. Only a unique
replacement with the exact executable and launch fingerprint can take over
the stored identity used by stop, restart, apply and cleanup operations.

For native SRBMiner telemetry and live logs, the Agent also recognizes a
relaunch that consumed the standalone `--pearl-k1` or `--gpu-power-tuner`
switches, or placed the first algorithm option in argv[0]. Reconstructing
the launch must match the full original fingerprint. The flight sheet,
process creation time and API listener must also agree. The Agent checks
identity again after reading statistics and drops the sample if it changed.
This observation uses a separate in-memory session and leaves the stored
process record intact. Ambiguous processes or unrecognized changes stay
unverified.

The `collect_miner_logs` command is intentionally on-demand rather than part of
heartbeat telemetry. It reads fixed built-in miner/launcher logs below
`managed_miner_runtime_dir`, selects the most recent 60 seconds,
removes terminal control sequences and common secret values, and enforces line,
tail, and JSON-size limits before returning. It does not accept a path or time
window from the controller. The Web live-log dialog repeatedly invokes this
same bounded command only while the dialog is open, de-duplicates overlapping
snapshots in the browser, and stops polling (cancelling an unclaimed command)
as soon as the dialog closes.

`allow_gpu_oc` must be true before any direct device adjustment or SRBMiner flight OC
is considered. The device-detail single-card action uses the official NVIDIA NVML driver API
on Windows and Linux and supports a power limit, core clock
offset, locked core clock, memory clock offset, locked memory clock, and fan
percentage. Legacy SRBMiner flight OC uses the A0/A1 arguments described
above. The Agent first
intersects values with its local bounds and then preflights NVML-reported
hardware limits for direct adjustments. Unsupported devices, missing
administrator/root permissions, and out-of-range values fail explicitly. The
source configuration defaults this switch off. A fresh Windows portable
installation enables it for NVIDIA devices. Use conservative values, monitor
temperature independently and test one GPU first. The controller builds
a structured `apply_gpu_profile` request for the selected NVIDIA card.

### OC manager (Windows and Linux)

Agents advertising `gpu_oc.manager.v1` support a per-card OC policy and report
recent observations in `inventory.oc_manager`. The controller and Agent must
both support this protocol. The existing `allow_gpu_oc` switch, local bounds,
driver checks and UUID binding still apply. Old agents keep the original
device and SRBMiner CLI paths. Enabling the new controls does not require
another service or a bootstrap change.

* An explicit per-GPU profile takes precedence over a flight-bound template,
  algorithm/model/board rules and the default template. Preview the resolution
  before applying the flight. Changes to templates require another flight
  application. Finish the handoff from a legacy SRBMiner OC flight first.
  A miner's explicit device indices cannot stand in for verified NVML UUIDs.
* The manager validates every requested target before launching a managed
  flight. It sets the initial limits between stopping the former process and
  launching the new one. Positive offsets can wait for a configured delay
  and two load samples. Delay is off by default. A change in process start time,
  session, GPU binding or saved settings invalidates a pending write. A pending
  offset is never relaunched from a stale timer after the Agent restarts.
* A successful application receipt accepts an intent. The observation worker
  samples on its own thread, including checks around 5, 15 and 60 seconds, and
  approximately every ten seconds thereafter. A verified record needs a
  continuously matching loaded observation window of at least 60 seconds.
  Longer tests under the intended workload are still needed to assess stability.
  Target watts, configured driver limit, enforced limit and actual draw have
  different meanings. Unsupported hardware readings remain unknown.
* Optional power recovery can lower a confirmed default limit once per intent.
  It requires a bound running worker, consecutive evidence of loss and a fresh
  driver check. It never writes clocks, offsets or voltage. Driver reset events,
  device loss and ambiguous ownership inhibit automatic changes. If an event
  cannot be assigned to a particular PCI address, check the host's driver
  logs before concluding that a specific board failed.
* Automatic fan control and fixed fan percentages are mutually exclusive.
  Temperature targets and hardware fan bounds must be compatible. The manager
  attempts to release its own fan targets on stop, clean exit or sensor failure.
  It stops issuing commands to inaccessible GPUs. After an interrupted shutdown,
  verify firmware fan control and temperatures before resuming a tuning session.
* Restore a known profile only after confirming the card, driver and algorithm.
  The time-limited comparison in the web UI is read-only. It never sweeps
  settings or initiates a benchmark. Stop mining or clear the owned OC to
  release the corresponding hardware controls.

The local applied-state journal remains `rigpilot-gpu-oc-state.json`.
The adjacent `rigpilot-oc-monitor.json` records intent, one-shot recovery
attempts, fault latches and last verified settings. Neither file is an
operator-editable list of commands. Keep both inside the protected runtime
directory.

The device list exposes `stop_mining` and `restart_mining` only to operators and
administrators for supported online Agents. Stop restores RigPilot-owned
SRBMiner and NVML OC before reporting completion. Restart uses the last active
flight sheet. Both commands reject extra payload fields and are recorded like
other remote tasks. Agents with managed mining enabled also advertise
`managed_mining.residue_repair.v1` for the two-phase scan/cleanup workflow.
Agents implementing per-role target fingerprints additionally advertise
`managed_mining.residue_repair.selective.v1`. Controllers must not send the
selective payload to older Agents. Agents supporting the schema-v3,
operator-selected non-exact candidate flow advertise
`managed_mining.residue_repair.explicit_candidate.v1`.

Use only public payout addresses. Do not place a
private key, seed phrase, exchange password, or API secret in a wallet or miner
configuration.

## Tests

```text
python -m pytest -q agent/tests
```
