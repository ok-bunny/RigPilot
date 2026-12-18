# Building RigPilot releases

Run commands from the repository root. For a source installation or an initial connection to a controller, start with the [project guide](../README.md). The following steps are for creating distribution archives.

Before building on Linux or macOS, run `sh scripts/prepare-unix-modes.sh` from the repository root. It restores the executable bits for the build scripts, launchers and image files.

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
$version = '0.8.70'
$full = ".\outputs\RigPilotAgent-$version-Windows-x64-Portable.zip"
$pin = Read-Host 'SHA-256 of the verified full ZIP'
.\deploy\windows\build-registration-app.ps1 -Package $full -ExpectedSha256 $pin -OutputDirectory .\outputs -Python (Get-Command python.exe).Source
```

The builder verifies the ZIP before and after embedding it in the x64 application. It writes an unsigned `Setup.exe` and a checksum file. At installation, enter your own controller URL, device name and single-use enrollment or replacement code. Verify enrollment, replacement, interrupted installation recovery and startup heartbeats on a disposable Windows machine before distribution. Continue to use the full ZIP for online Agent updates.
