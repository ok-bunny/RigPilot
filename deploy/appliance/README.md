# RigPilotOS image recipe

This directory contains the Linux disk builder, its Ubuntu 24.04 amd64 filesystem overlay, first-boot enrollment, the NVIDIA runtime checks, and the console and memory verification tools. The current recipe is **RigPilotOS 0.2.20**. Supply your own Linux Agent full archive and the build inputs below. This repository contains the recipe only.

## Inputs and build

From the repository root, run `sh scripts/prepare-unix-modes.sh` before building. The image overlay includes executable boot hooks and services.

1. Build a [Linux Agent full archive](../linux/README.md). The online-update archive lacks the installer required for first boot.
2. Obtain `NVIDIA-Linux-x86_64-615.78.08.run` from NVIDIA and the three matching Ubuntu packages listed below from a trusted Ubuntu package archive. Put the `.deb` files under `deploy/appliance/vendor/`. The builder verifies the expected hashes before touching the target disk.

   - `dkms_3.4.3-1ubuntu1_all.deb`
   - `linux-image-generic_6.8.0-142.142_amd64.deb`
   - `linux-headers-generic_6.8.0-142.142_amd64.deb`

3. Use a Linux build machine with a dedicated blank target disk, at least 6,000,000,000 bytes. The builder needs root privileges, debootstrap, the GPT/filesystem tools listed in the script, mount and chroot support, the specified Ubuntu packages, and binutils and a static `qemu-x86_64-static` or `qemu-x86_64` user emulator. Run `bash deploy/appliance/build-rigpilotos-target.sh --help` for the argument list. Supply the full Agent archive, its version, the NVIDIA installer, the `rootfs-overlay` directory and your build revision. **The target device passed to both `--target-device` and `--erase-confirm` will be erased.**

## Refreshing an existing image

For a new build, use the Linux **full** archive for Agent 0.9.15. The online update archive contains only the executable and release manifest.

The [seed refresh module](refresh_agent.py) checks an existing build record, the original and replacement archive manifests, and the system recipe. Use a disposable writable copy of a clean factory disk. A change to the kernel, driver, bootloader, first boot, services or fixed updater requires a full build. The [gzip writer](indexed_gzip.py) can reuse verified 4 MiB ranges from the preceding image. The resulting gzip file is self-contained.

These are library functions. The public recipe does not include a reference disk, a private build record, a range index or a machine-specific orchestrator. If you do not have matching inputs, follow the full build steps above.

## Configure one device

Configure each private device copy before first boot. In its root filesystem, create `/etc/rigpilotos-controller.env` as root with mode `0600`. Set `RIGPILOT_CONTROLLER_URL` to the HTTPS base URL of your own controller. This file contains a single line such as `RIGPILOT_CONTROLLER_URL=https://controller.example.invalid`. Replace the example hostname. The factory `user` and `root` accounts are password-locked. For local console access, set a unique password for `user` on the private copy with `passwd user` inside the mounted target chroot.

For automatic selection, set `RIGPILOT_CONTROLLER_URLS` instead of `RIGPILOT_CONTROLLER_URL`. Quote the entire space-separated value in the same root-owned file. List at most ten distinct HTTPS addresses serving **the same controller**. First boot sends one anonymous health check to each address and selects the fastest valid response. It verifies certificates and the enrollment protocol, rejects redirects and keeps the chosen address for interrupted exchanges. The removable media cannot override the destination. To enable failover after enrollment, prepare a private [Agent build](../BUILD-AND-TEST-GATES.md#controller-addresses) with the same trusted origins.

Generate a one-time enrollment token on your controller. On the separate provisioning partition, copy `rigpilot-enroll.example.json` to `rigpilot-enroll.json` and replace its placeholder. Boot with wired networking. The first-boot service waits for the controller, enrolls the Agent, and consumes the provisioning file after the installation completes. Keep any files containing real tokens or device credentials on that private device.

## Verify

`python -m pytest -q deploy/appliance/tests` exercises mock disks, package preflights and runtime policies on Linux. The `verify-unregistered-console.py` and `verify-enrolled-console.py` programs check a disposable test image through its serial console. Each accepts `--help` and uses the test machine’s explicitly configured local password from `RIGPILOTOS_TEST_PASSWORD`. The `memory/` tools record Linux memory and service measurements. These programs produce local reports that can contain system information.

## 中文说明

这里提供 RigPilotOS 0.2.20（Ubuntu 24.04 amd64）镜像的 Linux 构建配方、首次接入服务、NVIDIA 守护配置和验收工具。镜像、NVIDIA 安装程序、Ubuntu 安装包和部署身份需由构建者自行准备。

构建前在仓库根目录运行 `sh scripts/prepare-unix-modes.sh`，恢复构建器和镜像启动脚本的执行权限。

1. 先生成 Linux Agent 全量包，再准备以上三份 Ubuntu 软件包和对应版本的 NVIDIA 安装程序。构建器逐项校验哈希。使用专用空白目标磁盘，通过 `--help` 核对参数；构建器会擦除已确认的目标盘。
2. 在每台设备的独立磁盘副本中设置 `/etc/rigpilotos-controller.env`，文件归 root 所有，权限 `0600`，变量 `RIGPILOT_CONTROLLER_URL` 指向自己的 HTTPS 控制端。需要本地登录时，在该副本的 chroot 内用 `passwd user` 设置独立密码。
3. 如需首次接入自动测速，可改用 `RIGPILOT_CONTROLLER_URLS`，两个变量只设一个。多地址用空格分隔，整体加引号，限同一控制端的十个以内 HTTPS 地址。首次注册或继承时，系统校验证书与接入协议，选用响应最快的有效地址。中断重试沿用已选地址。运行时自动切换还需在私有 Agent 包中配置相同的信任列表。
4. 将控制端新生成的一次性接入码填入配置分区的 `rigpilot-enroll.json`。继承设备时改用 `rigpilot-replace.json` 和继承码。两份文件只能保留一份，均不能指定接入地址。连接有线网络后启动，在测试环境中使用上文的 pytest、串口或内存工具验收。

### 如何选择更新方式

首次制盘使用 Agent 0.9.15 的 Linux **全量安装包**。在线更新包只有程序和清单，无法提供首次安装需要的文件。

[预装包刷新模块](refresh_agent.py)适用于已有干净母盘、完整构建记录和新旧归档清单的场景。应在母盘的独立可写副本中更新。内核、驱动、引导、首次注册、服务或固定更新组件有变化时，请完整构建。[分块压缩模块](indexed_gzip.py)可复用上一版校验通过的 4 MiB 分块，产物是可独立解压的 gzip 文件。

公开源码提供上述函数，母盘、构建记录、分块索引和本机编排工具需由构建者自行准备。缺少匹配输入时，请按完整流程制盘。
