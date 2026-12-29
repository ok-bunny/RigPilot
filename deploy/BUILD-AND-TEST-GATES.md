# Building RigPilot releases

Run commands from the repository root. For a source installation or an initial connection to a controller, start with the [project guide](../README.md). The following steps are for creating distribution archives.

Before building on Linux or macOS, run `sh scripts/prepare-unix-modes.sh` from the repository root. It restores the executable bits for the build scripts, launchers and image files.

**Test suite compatibility.** This source update leaves the previous public tests in place. Some still target earlier adapters and update contracts. Use a matching regression suite before building a distributable Agent. The [source walkthrough](../docs/getting-started.md) and [script packaging steps](../docs/flight-sheets.md) run independently of those release checks.

**测试版本说明**　本次源码更新保留仓库原有测试，其中部分用例仍对应早期适配器与升级协议。制作正式 Agent 发行包前需要与源码匹配的回归测试。可以直接按[源码入门](../docs/getting-started.zh-CN.md)接入设备或[打包适配脚本](../docs/flight-sheets.zh-CN.md)。

## Controller

The offline controller archive targets CPython 3.10 on Linux x86_64. On an Ubuntu 22.04 amd64 build host with that interpreter, restore the runtime dependencies into a new or empty wheel directory before building. The lock file pins the SHA-256 digest of each accepted wheel. Keep the wheel directory outside version control.

```sh
python3.10 -m pip download --require-hashes --only-binary=:all: \
  -r deploy/controller-runtime/requirements-controller-linux-py310.lock \
  -d deploy/controller-runtime/wheelhouse/linux-x86_64-py310
bash deploy/build-all-releases.sh --skip-linux
```

The builder checks the wheel names and digests, adds the controller payload and writes the archive and checksum to `outputs/`. The [controller HTTP checks](CONTROLLER-HTTP-SMOKE.md) exercise the packaged application using a separate database and simulated devices.

## Controller addresses

By default, enter your own HTTPS controller URL at first contact. The public Agent ships with an empty `TRUSTED_ORIGINS` tuple in [agent/bootstrap_origins.py](../agent/bootstrap_origins.py).

For a private build, you can set that tuple to distinct, lowercase HTTPS origins of a single controller before packaging. Use DNS names or canonical public IPv4 addresses with valid certificates. Omit ports, paths and trailing slashes. Keep the list private and consistent across upgrades. On first enrollment or replacement, the `auto` option tests those origins without credentials and uses the fastest verified response. If none qualify, enter the address manually or check the private build. A pending exchange keeps its address. Automatic failover after enrollment requires more than one trusted origin and an active address in that list.

## Linux Agent

Build the x86_64 Agent on Ubuntu 22.04 amd64 with glibc 2.35 and a Python installation with `venv` support. The builder installs its pinned dependencies, runs the Agent suite and validates both archive layouts. Use a new output directory for a repeated build of the same version.

```sh
bash deploy/linux/build-ubuntu-portable.sh --check-build-host
bash deploy/build-all-releases.sh --skip-controller
```

The full archive contains the systemd installer. The online-update archive contains the frozen Agent and a release manifest. See [Ubuntu Agent packaging](linux/README.md).

## Windows Agent

Use Windows, a `win-amd64` Python interpreter and the .NET 8 SDK. In PowerShell at the repository root, pass the path to your x64 Python executable.

```powershell
.\deploy\windows\build-windows-portable.ps1 -PythonPath (Get-Command python.exe).Source
```

The builder runs the Windows contract tests, checks the frozen executable and verifies the contents of the full ZIP. See the [Windows packaging guide](windows/README-Windows.md).

### Optional Windows registration app

After verifying the full ZIP, you can build a Chinese-language registration app with Windows PowerShell 5.1 and .NET Framework 4.8 on Windows x64. Use the actual ZIP version and its previously recorded SHA-256.

```powershell
$version = '0.9.12'
$full = ".\outputs\RigPilotAgent-$version-Windows-x64-Portable.zip"
$pin = Read-Host 'SHA-256 of the verified full ZIP'
.\deploy\windows\build-registration-app.ps1 -Package $full -ExpectedSha256 $pin -OutputDirectory .\outputs -Python (Get-Command python.exe).Source
```

The builder verifies the ZIP before and after embedding it in the x64 application. It writes an unsigned `Setup.exe` and a checksum file. At installation, enter your own controller URL, device name and single-use enrollment or replacement code. Verify enrollment, replacement, interrupted installation recovery and startup heartbeats on a disposable Windows machine before distribution. Continue to use the full ZIP for online Agent updates.

## Bootstrap v2 maintenance

The full archives from this source version include Bootstrap v2. Use the verified Windows portable ZIP or Ubuntu full archive for a new installation. Use the Windows portable ZIP or the Linux OnlineUpdate archive for a compatible online update. The online protocol updates the Agent program and preserves the installed launcher and updater.

For an enrolled installation that needs new fixed components, build a separate maintenance kit from your own verified **0.9.12 full archive**. Use a matching host, an empty output directory and a SHA-256 from your independently reviewed build record. The kit builder also verifies the payload manifest, the adjacent checksum file and the exact launcher/updater pair in [bootstrap_pairs.py](../agent/bootstrap_pairs.py). Preserve the original LF line endings.

### Ubuntu

Run from the repository root. Enter a previously verified SHA-256 when prompted.

```bash
mkdir -p outputs/maintenance
read -r -p 'Verified full archive SHA-256: ' pin
python3 deploy/build-bootstrap-maintenance.py linux \
  outputs/RigPilotAgent-0.9.12-Ubuntu-x86_64.tar.gz \
  --sha256 "$pin" --output outputs/maintenance
```

### Windows

Run from the repository root in PowerShell using x64 Python.

```powershell
New-Item -ItemType Directory -Path .\outputs\maintenance -Force | Out-Null
$pin = Read-Host 'Verified full archive SHA-256'
python.exe .\deploy\build-bootstrap-maintenance.py windows `
  .\outputs\RigPilotAgent-0.9.12-Windows-x64-Portable.zip `
  --sha256 $pin --output .\outputs\maintenance
```

### Install the verified kit locally

1. Keep the kit out of the online release library. Test the build in isolation before distribution. The maintenance tool expects a standard, enrolled installation with a validated identity. Compatibility with other builds is not guaranteed.
2. Arrange independent administrator access and a maintenance window with no pending commands. Verify the outer archive digest through a trusted channel. Extract it into a separate administrator-only directory, leaving the inner full archive intact.
3. From the extracted kit directory, run `sudo /usr/bin/python3 -I ./Maintain.py` on Ubuntu or `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File .\Install-BootstrapV2.ps1` in an elevated Windows PowerShell session. These commands perform preflight only.
4. Read the preflight result. On success, repeat the same command with `--apply` on Ubuntu or `-Apply` on Windows. The tool preserves the device identity and checks two authenticated heartbeats from the same new process. Check the resulting Agent version and original running state.
5. If interrupted, retain the kit and recovery files. Read the [Linux recovery notes](linux/maintenance/README.txt) or [Windows recovery notes](windows/maintenance/README-Windows.md) before taking further action.

For an offline sample check and an independent script ZIP, see [Flight scripts](../scripts/MINER-ADAPTERS.en.md). A script ZIP contains no miner binary.
