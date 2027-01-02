# Windows 旧设备一次性维护 · Agent 0.9.15 / Bootstrap v2

本包用于已注册且已启用受保护自启动的 Windows x64 设备。只在您明确选定的设备上本地运行。请勿上传至 Agent 在线更新库、批量下发、复制到矿机的安装目录或用它注册新设备。普通在线更新继续保留本机固定启动器和更新器。

本维护工具使用本地构建并验证的 0.9.15 完整包。先确认当前安装符合预检要求，再更新启动器、更新器与 Agent。不要单独替换固定件。试运行使用新程序的两次认证心跳，原版本槽在整个事务中保留。已经结束的安装不能用本工具降级。

## 开始前

1. 从可信交付记录核对外层维护 ZIP 的文件名和 SHA-256。解压至独立的本地管理员专用目录。保留内层 `RigPilotAgent-0.9.15-Windows-x64-Portable.zip` 原件，勿二次解压或改名。可按包内 `SHA256SUMS` 复核文件。脚本内另固定校验完整 ZIP 的摘要。
2. 确认设备能向自己的控制端正常认证并发送心跳，控制端及现场人员都已暂停发起新操作。等待注册、身份继承、在线更新、回滚恢复和待续挖事务结束。准备好本机管理员会话和故障时的本地访问方式。
3. 工具只处理 Windows 已知文件夹 CommonApplicationData 下的 `RigPilotAgentPortable`。需要本地 NTFS、现有 SYSTEM 自启动任务、完整状态与配置、受保护的安装目录及固定件、有效的在线更新就绪记录。活动版本槽须有已上报的确认记录。预检失败时请先复核原安装，勿绕过 ACL 或手工删除状态文件。

## 操作

以管理员身份打开 Windows PowerShell 5.1，进入解压目录。下列命令的 RemoteSigned 仅适用于当前 PowerShell 进程。若 Windows 为下载文件添加了来源标记并拦截未签名脚本，请先通过可信交付记录核对摘要，再按当地安全策略处理。不要永久降低执行策略。先运行只读预检。

```powershell
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File .\Install-BootstrapV2.ps1
```

预检通过后，在维护窗口执行以下命令。

```powershell
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File .\Install-BootstrapV2.ps1 -Apply
```

应用会核对文件清单、程序版本和现有进程的记录。若 Agent 正在运行，工具将结束已核实路径、PID 和创建时间的 Agent 实例。工具保留现有身份、配置、节点、矿工数据和运行意图，不主动停止矿工或重启系统。切换期间管理连接会短暂中断。工具复用原自启动任务，在缺少更新恢复任务时补装匹配本目录的一个恢复任务。

新程序将通过原配置连接控制端。即便原 Agent 已停止，验证时也会临时启动，因此应确保此时没有待执行的设备命令。工具等待同一进程的两次认证心跳，最长 120 秒，并复核事务 ID、程序、固定组件和进程身份。成功后清除本次事务副本并保留原运行或停止状态。重复执行同一已完成的安装不会重复启动服务。脚本退出码为 0 才表示所选操作完成。

## 失败和断电恢复

失败时工具尝试恢复原程序、版本指针、就绪标记和运行状态。若遇断电、手工中止或提示恢复未完成，保留原维护包及安装目录中的 `data\bootstrap-v2` 等现场文件。用同一份已核对摘要的包在管理员会话中执行以下命令，仅处理尚未完成的事务。

```powershell
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File .\Install-BootstrapV2.ps1 -Rollback
```

也可以再次执行 `-Apply`，先处理未完成事务，再重新预检和安装。已确认提交的事务只完成收尾，`-Rollback` 不能将已完成的升级降级。若发现身份、任务、路径、ACL、进程或文件摘要发生无法核实的变化，工具会保留现场并停止。请在本机检查任务和程序状态，勿强杀陌生进程、改写状态或反复重试。
