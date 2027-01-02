# Local-only maintenance for an enrolled, ACL-protected Windows installation.
# The build replaces this script's digest pin before packaging. Never load or
# execute maintenance code from an online update or a mutable installation.
[CmdletBinding()]
param([switch]$Apply,[switch]$Rollback)
$ErrorActionPreference = "Stop"
if ($Apply -and $Rollback) { throw "Choose either -Apply or -Rollback." }
$ExpectedZip = "__FULL_SHA256__"
$Kit = $PSScriptRoot
$TargetVersion = "0.9.15"
$Utf8 = New-Object Text.UTF8Encoding($false)
$PowerShell = Join-Path ([Environment]::SystemDirectory) "WindowsPowerShell\v1.0\powershell.exe"

function Get-Digest([string]$Path) {
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()
}

function Get-BytesDigest([byte[]]$Bytes) {
    $Hasher = [Security.Cryptography.SHA256]::Create()
    try { return ([BitConverter]::ToString($Hasher.ComputeHash($Bytes))).Replace("-","").ToLowerInvariant() }
    finally { $Hasher.Dispose() }
}

function Assert-Plain([string]$Path,[bool]$Directory=$false) {
    $Attributes = [IO.File]::GetAttributes($Path)
    if (($Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        [bool]($Attributes -band [IO.FileAttributes]::Directory) -ne $Directory) {
        throw "Unsafe file type or link detected in maintenance path."
    }
}

function Assert-Boundary([string]$Path,[bool]$Private=$false,[bool]$Locked=$true) {
    $Acl = Get-Acl -LiteralPath $Path
    $SidType = [Security.Principal.SecurityIdentifier]
    $Owner = $Acl.GetOwner($SidType).Value
    $Admins = "S-1-5-32-544"
    $System = "S-1-5-18"
    if (($Locked -and (-not $Acl.AreAccessRulesProtected -or $Owner -ne $Admins)) -or
        $Owner -notin @($Admins,$System)) { throw "Unsafe owner or inherited security boundary." }
    $AdminFull = $false
    $SystemFull = $false
    foreach ($Rule in $Acl.GetAccessRules($true,$true,$SidType)) {
        if ($Rule.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow) {
            throw "Unexpected access denial on a maintenance target."
        }
        $Sid = $Rule.IdentityReference.Value
        $Rights = [long]$Rule.FileSystemRights
        if ($Sid -notin @($Admins,$System)) {
            if ($Private -or ($Rights -band 0x500D0156)) {
                throw "Installation ACL permits unauthorized access."
            }
        }
        elseif (($Rights -band 0x1F01FF) -eq 0x1F01FF -and
            -not ($Rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly)) {
            if ($Sid -eq $Admins) { $AdminFull = $true } else { $SystemFull = $true }
        }
    }
    if (-not ($AdminFull -and $SystemFull)) { throw "Missing Administrators/SYSTEM full access." }
}

function Read-Document([string]$Path,[int]$Limit=32768) {
    Assert-Plain $Path
    if ((Get-Item -LiteralPath $Path -Force).Length -gt $Limit) { throw "Metadata exceeds the allowed size." }
    try { $Value = [IO.File]::ReadAllText($Path,$Utf8) | ConvertFrom-Json -ErrorAction Stop }
    catch { throw "Could not parse protected metadata." }
    if ($null -eq $Value -or $Value -isnot [pscustomobject]) { throw "Invalid metadata document." }
    return $Value
}

function Assert-Fields($Record,[string[]]$Names) {
    if ((Compare-Object @($Record.PSObject.Properties.Name) $Names -CaseSensitive).Count -ne 0) {
        throw "Unexpected metadata fields."
    }
}

function Write-Document([string]$Path,$Value) {
    $Temp = Join-Path (Split-Path -Parent $Path) (".bootstrap-" + [guid]::NewGuid().ToString("N") + ".tmp")
    try {
        $Bytes = $Utf8.GetBytes(($Value | ConvertTo-Json -Depth 8 -Compress) + [Environment]::NewLine)
        $File = [IO.File]::Open($Temp,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
        try { $File.Write($Bytes,0,$Bytes.Length); $File.Flush($true) } finally { $File.Dispose() }
        if ([IO.File]::Exists($Path)) {
            Assert-Plain $Path
            $Discard = $Temp + ".bak"
            [IO.File]::Replace($Temp,$Path,$Discard,$false)
            [IO.File]::Delete($Discard)
        }
        else { [IO.File]::Move($Temp,$Path) }
    }
    finally { if ([IO.File]::Exists($Temp)) { [IO.File]::Delete($Temp) } }
}

function Join-Payload([string]$Base,[string]$Name) {
    if ([string]::IsNullOrWhiteSpace($Name) -or $Name -match '[\\:?*|<>"\x00-\x1f]' -or
        $Name -match '^(data|versions)(/|$)' -or
        $Name -match '(^|/)([. ]*|[^/]*[. ]|CON|AUX|PRN|NUL|COM[1-9]|LPT[1-9])(/|$)') {
        throw "Unsafe payload member."
    }
    $Path = [IO.Path]::GetFullPath((Join-Path $Base $Name.Replace('/','\')))
    if (-not $Path.StartsWith($Base + '\',[StringComparison]::OrdinalIgnoreCase)) { throw "Unsafe payload path." }
    $Parent = [IO.Directory]::GetParent($Path)
    while ($Parent.FullName -ne $Base) {
        if ($Parent.Exists) { Assert-Plain $Parent.FullName $true }
        $Parent = $Parent.Parent
    }
    return $Path
}

function Assert-Manifest($Manifest) {
    Assert-Fields $Manifest @("schema_version","version","platform","architecture","files")
    if ($Manifest.schema_version -is [bool] -or $Manifest.schema_version -ne 1 -or
        $Manifest.version -notmatch '^\d+\.\d+\.\d+$' -or $Manifest.platform -cne "windows" -or
        $Manifest.architecture -cne "x86_64") { throw "Invalid release manifest." }
    foreach ($Name in @("RigPilotAgent.exe","portable-agent.ps1","RigPilotAgentUpdater.ps1","Start-RigPilotAgent.bat")) {
        if ($Manifest.files.$Name -cnotmatch '^[a-f0-9]{64}$') { throw "A required release member is missing." }
    }
}

function Read-Kit([string]$Destination="") {
    $Archive = Join-Path $Kit "RigPilotAgent-0.9.15-Windows-x64-Portable.zip"
    Assert-Plain $Archive
    if ($ExpectedZip -cnotmatch '^[0-9a-f]{64}$') { throw "Unsealed maintenance script." }
    Add-Type -AssemblyName System.IO.Compression
    $Source = [IO.File]::Open($Archive,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
    try {
        if ($Source.Length -gt 512MB -or (Get-Digest $Archive) -cne $ExpectedZip) { throw "Full ZIP digest mismatch." }
        $Zip = [IO.Compression.ZipArchive]::new($Source,[IO.Compression.ZipArchiveMode]::Read,$true)
        try {
            $RootName = "RigPilotAgent-Portable/"
            $Entries = @{}
            $Hashes = @{}
            $Total = 0L
            foreach ($Entry in $Zip.Entries) {
                if (-not $Entry.FullName.StartsWith($RootName,[StringComparison]::Ordinal)) { throw "Unexpected ZIP root." }
                $Name = $Entry.FullName.Substring($RootName.Length)
                $Total += $Entry.Length
                if ($Entries.ContainsKey($Name) -or $Entries.Count -ge 10000 -or $Total -gt 1GB -or
                    ($Entry.ExternalAttributes -band 1024) -or (($Entry.ExternalAttributes -shr 16) -band 0xF000) -eq 0xA000) {
                    throw "Duplicate, oversized or unsafe ZIP member."
                }
                $null = Join-Payload $Root $Name
                $Entries[$Name] = $Entry
                $Stream = $Entry.Open()
                $Hasher = [Security.Cryptography.SHA256]::Create()
                try { $Hashes[$Name] = ([BitConverter]::ToString($Hasher.ComputeHash($Stream))).Replace("-","").ToLowerInvariant() }
                finally { $Stream.Dispose(); $Hasher.Dispose() }
            }
            $ManifestEntry = $Entries["agent-release.json"]
            if ($null -eq $ManifestEntry -or $ManifestEntry.Length -gt 2MB) { throw "Missing or oversized release manifest." }
            $Reader = [IO.StreamReader]::new($ManifestEntry.Open(),$Utf8)
            try { $Manifest = $Reader.ReadToEnd() | ConvertFrom-Json } finally { $Reader.Dispose() }
            Assert-Manifest $Manifest
            if ($Manifest.version -cne $TargetVersion -or
                @($Manifest.files.PSObject.Properties).Count + 1 -ne $Entries.Count) { throw "Unexpected release version or member count." }
            foreach ($Pair in $Manifest.files.PSObject.Properties) {
                if ($Pair.Name -eq "agent-release.json" -or $Pair.Value -cnotmatch '^[0-9a-f]{64}$' -or
                    $Hashes[$Pair.Name] -cne $Pair.Value) { throw "A release member failed SHA-256 verification." }
            }
            foreach ($Name in @("portable-agent.ps1","RigPilotAgentUpdater.ps1")) {
                $Reader = [IO.StreamReader]::new($Entries[$Name].Open(),$Utf8)
                try { if ($Reader.ReadLine() -cne "# RigPilot-Bootstrap: 2") { throw "Missing Bootstrap v2 marker." } }
                finally { $Reader.Dispose() }
            }
            if ($Destination) {
                foreach ($Name in $Entries.Keys) {
                    $Path = Join-Payload $Destination $Name
                    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($Path))
                    $InputStream = $Entries[$Name].Open()
                    try {
                        $OutputStream = [IO.File]::Open($Path,[IO.FileMode]::CreateNew)
                        try { $InputStream.CopyTo($OutputStream); $OutputStream.Flush($true) } finally { $OutputStream.Dispose() }
                    }
                    finally { $InputStream.Dispose() }
                    if ((Get-Digest $Path) -cne $Hashes[$Name]) { throw "Staged payload verification failed." }
                }
            }
            return [pscustomobject]@{files=$Hashes; size=$Total}
        }
        finally { $Zip.Dispose() }
    }
    finally { $Source.Dispose() }
}

function Enter-Lock([string]$Name,[int]$Seconds=15) {
    $Mutex = New-Object Threading.Mutex($false,$Name)
    try {
        try { $Acquired = $Mutex.WaitOne([TimeSpan]::FromSeconds($Seconds)) }
        catch [Threading.AbandonedMutexException] { $Acquired = $true }
        if (-not $Acquired) { throw "Another installation, launch or update is in progress." }
        return $Mutex
    }
    catch { $Mutex.Dispose(); throw }
}

function Exit-Lock($Mutex) {
    try { $Mutex.ReleaseMutex() } finally { $Mutex.Dispose() }
}

function Get-InstallationTask([bool]$Recovery=$false) {
    $Name = $StartName
    $Arguments = '-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "' +
        (Join-Path $Root "portable-agent.ps1") + '" -Action Start -Scheduled'
    if ($Recovery) {
        $Name = $RecoveryName
        $Arguments = '-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "' +
            (Join-Path $Root "RigPilotAgentUpdater.ps1") + '" -Action Recover -PortableRoot "' + $Root + '"'
    }
    $Task = Get-ScheduledTask -TaskName $Name -TaskPath "\" -ErrorAction SilentlyContinue
    if ($null -eq $Task -and $Recovery) { return $null }
    if ($null -eq $Task -or $Task.State -eq "Disabled" -or @($Task.Actions).Count -ne 1 -or
        $Task.Actions[0].Execute -ne $PowerShell -or $Task.Actions[0].WorkingDirectory -ne $Root -or
        $Task.Actions[0].Arguments -cne $Arguments -or $Task.Principal.RunLevel -ne "Highest") {
        throw "Protected task is missing, disabled or has unexpected actions."
    }
    $User = [string]$Task.Principal.UserId
    if ($User -ne "S-1-5-18" -and
        ([Security.Principal.NTAccount]::new($User)).Translate([Security.Principal.SecurityIdentifier]).Value -ne "S-1-5-18") {
        throw "The installed task does not run as SYSTEM."
    }
    return $Task
}

function Assert-Installation {
    foreach ($Path in @($Root,$Data)) {
        Assert-Plain $Path $true
        Assert-Boundary $Path ($Path -eq $Data)
    }
    foreach ($Name in @("portable-agent.ps1","RigPilotAgentUpdater.ps1")) {
        $Path = Join-Path $Root $Name
        Assert-Plain $Path
        Assert-Boundary $Path
    }
    foreach ($Name in @("config.json","state.json")) {
        $Path = Join-Path $Data $Name
        Assert-Plain $Path
        Assert-Boundary $Path $true $false
    }
    $null = Read-Document (Join-Path $Data "config.json") 2MB
    $State = Read-Document (Join-Path $Data "state.json") 64MB
    if ($State.agent_id -cnotmatch '^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$' -or
        $State.agent_secret -cnotmatch '^rpa_[A-Za-z0-9_-]{48}$') { throw "No complete enrolled identity." }
    $null = Get-InstallationTask
    return Get-BytesDigest ($Utf8.GetBytes($State.agent_id + "|" + $State.agent_secret))
}

function Assert-Ready {
    $Path = Join-Path $Data "agent-update-ready.json"
    Assert-Boundary $Path $true $false
    $Ready = Read-Document $Path
    Assert-Fields $Ready @("schema_version","acl_protected","updater_sha256")
    if ($Ready.schema_version -is [bool] -or $Ready.schema_version -ne 1 -or
        $Ready.acl_protected -isnot [bool] -or -not $Ready.acl_protected -or
        $Ready.updater_sha256 -cne (Get-Digest (Join-Path $Root "RigPilotAgentUpdater.ps1"))) {
        throw "The protected updater readiness marker is invalid."
    }
}

function Assert-NoConflicts {
    foreach ($Name in @(".state.json.enrollment-pending",".state.json.replacement-pending",
                         "bootstrap-confirmed.json","bootstrap-maintenance.json")) {
        if (Test-Path -LiteralPath (Join-Path $Data $Name)) { throw "Another maintenance or identity operation is pending." }
    }
    $Updates = Join-Path $Data "agent-updates"
    if (-not (Test-Path -LiteralPath $Updates)) { return }
    Assert-Plain $Updates $true
    $Resume = Join-Path $Updates "miner-resume"
    if (Test-Path -LiteralPath $Resume) {
        Assert-Plain $Resume $true
        if (@(Get-ChildItem -LiteralPath $Resume -Force -Filter "*.json").Count) {
            throw "A managed-miner resume is pending."
        }
    }
    $Staged = Join-Path $Updates "staged"
    if (-not (Test-Path -LiteralPath $Staged)) { return }
    Assert-Plain $Staged $true
    foreach ($Job in Get-ChildItem -LiteralPath $Staged -Directory -Force) {
        if ($Job.Name -cnotmatch '^[0-9a-f]{32}$') { continue }
        Assert-Plain $Job.FullName $true
        $Restart = Join-Path $Job.FullName "recovery-restart.json"
        if (Test-Path -LiteralPath $Restart) {
            if ((Read-Document $Restart).phase -notin @("cancelled","abandoned")) {
                throw "Update recovery is still pending."
            }
        }
        if (-not (Test-Path -LiteralPath (Join-Path $Job.FullName "activation-result.json")) -and
            ((Test-Path -LiteralPath (Join-Path $Job.FullName "updater-ready.json")) -or
             (Test-Path -LiteralPath (Join-Path $Job.FullName "release.zip")) -or
             (Test-Path -LiteralPath (Join-Path $Job.FullName "bundle")))) {
            throw "An online update is still staged."
        }
    }
}

function Get-ActiveInstallation {
    $PointerPath = Join-Path $Data "active-agent.json"
    $Relative = "RigPilotAgent.exe"
    $Active = $Root
    if (Test-Path -LiteralPath $PointerPath) {
        $Pointer = Read-Document $PointerPath
        Assert-Fields $Pointer @("schema_version","version","relative_executable","activation_id","command_id")
        if ($Pointer.schema_version -is [bool] -or $Pointer.schema_version -ne 1 -or
            $Pointer.version -notmatch '^\d+\.\d+\.\d+$' -or $Pointer.activation_id -cnotmatch '^[0-9a-f]{32}$' -or
            $Pointer.command_id -cnotmatch '^[0-9a-f-]{36}$' -or
            $Pointer.relative_executable -cne "versions/$($Pointer.version)/RigPilotAgent.exe") {
            throw "Unknown current version pointer."
        }
        $Versions = Join-Path $Root "versions"
        $Active = Join-Path $Versions $Pointer.version
        Assert-Plain $Versions $true
        Assert-Plain $Active $true
        $Relative = $Pointer.relative_executable
        $Reported = Join-Path $Data "agent-updates\reported"
        Assert-Plain $Reported $true
        $Receipt = Read-Document (Join-Path $Reported ($Pointer.activation_id + ".json"))
        if ($Receipt.reported -isnot [bool] -or -not $Receipt.reported -or
            $Receipt.version -cne $Pointer.version -or $Receipt.command_id -cne $Pointer.command_id -or
            $Receipt.activation_id -cne $Pointer.activation_id -or
            $Receipt.agent_id -cne (Read-Document (Join-Path $Data "state.json") 64MB).agent_id) {
            throw "Current activation has not been confirmed and reported."
        }
    }
    $Manifest = Read-Document (Join-Path $Active "agent-release.json") 2MB
    Assert-Manifest $Manifest
    $Exe = Join-Path $Active "RigPilotAgent.exe"
    Assert-Plain $Exe
    Assert-Boundary $Exe $false $false
    if (($Active -ne $Root -and $Manifest.version -cne $Pointer.version) -or
        $Manifest.files.'RigPilotAgent.exe' -cne (Get-Digest $Exe) -or
        [version]$Manifest.version -gt [version]$TargetVersion) {
        throw "Installed Agent verification failed or maintenance would downgrade it."
    }
    return [pscustomobject]@{relative=$Relative; version=$Manifest.version; hash=$Manifest.files.'RigPilotAgent.exe'}
}

function Get-LiveAgent([string]$Relative) {
    if ($Relative -cnotmatch '^(versions/[0-9]+\.[0-9]+\.[0-9]+/)?RigPilotAgent\.exe$') { throw "Unsafe Agent path." }
    $Expected = Join-Path $Root $Relative.Replace('/','\')
    $Found = $null
    foreach ($Process in @(Get-Process -Name "RigPilotAgent" -ErrorAction SilentlyContinue)) {
        if ($Process.HasExited) { continue }
        $null = $Process.Handle
        if ([string]::IsNullOrWhiteSpace($Process.Path)) { throw "Agent process path unavailable." }
        if (-not $Process.Path.StartsWith($Root + '\',[StringComparison]::OrdinalIgnoreCase)) { continue }
        if ($null -ne $Found -or $Process.Path -ne $Expected) { throw "Unexpected Agent process in this installation." }
        $Record = Read-Document (Join-Path $Data "agent.pid.json")
        if (($Record.pid -isnot [int] -and $Record.pid -isnot [long]) -or
            $Record.pid -ne $Process.Id -or $Record.executable_path -ne $Expected -or
            $Record.started_at -cne $Process.StartTime.ToUniversalTime().ToString("o")) {
            throw "Agent PID, executable path or creation time mismatch. No unverified process will be stopped."
        }
        $Found = $Process
    }
    return $Found
}

function Stop-VerifiedAgent($Instance) {
    if ($null -eq $Instance -or $Instance.HasExited) { return }
    # Get-LiveAgent holds the validated process handle across this call.
    $Instance.Kill()
    if (-not $Instance.WaitForExit(15000)) { throw "Verified Agent process did not exit." }
}

function Start-InstalledAgent([string]$Relative) {
    $Timer = [Diagnostics.Stopwatch]::StartNew()
    do {
        $Task = Get-InstallationTask
        if ([string]$Task.State -eq "Ready") { break }
        Start-Sleep -Milliseconds 300
    } while ($Timer.Elapsed.TotalSeconds -lt 30)
    if ([string]$Task.State -ne "Ready") { throw "The original launcher task is busy." }
    Start-ScheduledTask -TaskName $StartName -TaskPath "\"
    $Timer.Restart()
    do {
        try { $Instance = Get-LiveAgent $Relative }
        catch { $Instance = $null } # PID publication follows process creation.
        if ($null -ne $Instance -and -not $Instance.HasExited) { return $Instance }
        Start-Sleep -Milliseconds 500
    } while ($Timer.Elapsed.TotalSeconds -lt 30)
    throw "The protected startup task did not produce an identifiable Agent."
}

function Ensure-RecoveryTask {
    if ($null -eq (Get-InstallationTask $true)) {
        & $PowerShell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $Root "portable-agent.ps1") -Action EnsureRecovery | Out-Host
        if ($LASTEXITCODE -ne 0 -or $null -eq (Get-InstallationTask $true)) {
            throw "Could not verify the recovery watchdog."
        }
    }
}

function Remove-NewRecoveryTask {
    if ($null -ne (Get-InstallationTask $true)) {
        Unregister-ScheduledTask -TaskName $RecoveryName -TaskPath "\" -Confirm:$false -ErrorAction Stop
    }
}

function Get-Request($Txn) {
    return [ordered]@{
        id=$Txn.id; version=$TargetVersion
        agent_sha256=$Package.files["RigPilotAgent.exe"]
        launcher_sha256=$Package.files["portable-agent.ps1"]
        updater_sha256=$Package.files["RigPilotAgentUpdater.ps1"]
    }
}

function Test-Confirmation($Txn,$Instance) {
    $Path = Join-Path $Data "bootstrap-confirmed.json"
    if (-not (Test-Path -LiteralPath $Path)) { return $false }
    $Receipt = Read-Document $Path
    $Request = Get-Request $Txn
    Assert-Fields $Receipt (@($Request.Keys) + @("heartbeats","pid"))
    foreach ($Field in $Request.Keys) {
        if ($Receipt.$Field -isnot [string] -or $Receipt.$Field -cne $Request[$Field]) { throw "Confirmation does not match this transaction." }
    }
    if (($Receipt.heartbeats -isnot [int] -and $Receipt.heartbeats -isnot [long]) -or
        ($Receipt.pid -isnot [int] -and $Receipt.pid -isnot [long]) -or $Receipt.heartbeats -ne 2 -or
        $Receipt.pid -ne $Instance.Id -or $Receipt.pid -le 0 -or $Instance.HasExited -or
        (Get-Item -LiteralPath $Path -Force).LastWriteTimeUtc -lt $Instance.StartTime.ToUniversalTime()) {
        throw "Confirmation does not prove two heartbeats from this process."
    }
    return $true
}

function Wait-Confirmation($Txn,$Instance) {
    $Timer = [Diagnostics.Stopwatch]::StartNew()
    do {
        if ($Instance.HasExited) { throw "The candidate exited before confirmation." }
        if (Test-Confirmation $Txn $Instance) { return }
        Start-Sleep -Milliseconds 500
    } while ($Timer.Elapsed.TotalSeconds -lt 120)
    if (-not (Test-Confirmation $Txn $Instance)) { throw "No authenticated two-heartbeat confirmation within 120 seconds." }
}

function Get-Target([string]$Name) {
    if ($Name -ceq "data/active-agent.json" -or $Name -ceq "data/agent-update-ready.json") {
        return Join-Path $Root $Name.Replace('/','\')
    }
    if (-not $Package.files.ContainsKey($Name)) { throw "Unrecognized transaction target." }
    return Join-Payload $Root $Name
}

function Get-TargetHash([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return "" }
    Assert-Plain $Path
    return Get-Digest $Path
}

function Save-Plan($Txn) {
    $Previous = Read-Document (Join-Path $Root "agent-release.json") 2MB
    Assert-Manifest $Previous
    $Names = @("portable-agent.ps1","RigPilotAgentUpdater.ps1")
    $Names += @($Package.files.Keys | Where-Object { $_ -notin @("portable-agent.ps1","RigPilotAgentUpdater.ps1") } | Sort-Object)
    $Names += @("data/agent-update-ready.json","data/active-agent.json")
    $Entries = @()
    [void][IO.Directory]::CreateDirectory($Backup)
    $ReadyHash = $Package.files["RigPilotAgentUpdater.ps1"]
    Write-Document (Join-Path $New "ready.json") ([ordered]@{schema_version=1;acl_protected=$true;updater_sha256=$ReadyHash})
    foreach ($Name in $Names) {
        $Path = Get-Target $Name
        $OldHash = Get-TargetHash $Path
        $NewHash = $Package.files[$Name]
        if ($Name -ceq "data/active-agent.json") { $NewHash = "" }
        if ($Name -ceq "data/agent-update-ready.json") { $NewHash = Get-Digest (Join-Path $New "ready.json") }
        if ($OldHash) {
            if (-not $Name.StartsWith("data/") -and $Name -ne "agent-release.json" -and
                $Previous.files.$Name -cne $OldHash) { throw "A previous release file is unknown or modified." }
            if ($Name -eq "agent-release.json" -or -not $Name.StartsWith("data/")) {
                Assert-Boundary $Path $false $false
            }
        }
        if ($OldHash -ceq $NewHash) { continue }
        if ($OldHash) {
            $Saved = Join-Path $Backup ([string]$Entries.Count)
            [IO.File]::Copy($Path,$Saved,$false)
            if ((Get-Digest $Saved) -cne $OldHash) { throw "A rollback copy failed verification." }
        }
        $Entries += [pscustomobject]@{name=$Name; old=$OldHash; new=$NewHash}
    }
    $Txn.entries = $Entries
    $Txn.phase = "prepared"
    Write-Document $Journal $Txn
}

function Copy-VerifiedFile([string]$Source,[string]$Path,[string]$Digest) {
    Assert-Plain $Source
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($Path))
    $Temp = Join-Path $Work "publishing.tmp"
    $Discard = Join-Path $Work "discard.tmp"
    foreach ($File in @($Temp,$Discard)) {
        if ([IO.File]::Exists($File)) { Assert-Plain $File; [IO.File]::Delete($File) }
    }
    [IO.File]::Copy($Source,$Temp,$false)
    if ((Get-Digest $Temp) -cne $Digest) { throw "File changed before publication." }
    if ([IO.File]::Exists($Path)) {
        Assert-Plain $Path
        # A locked script must retain the exact trusted owner and DACL even
        # if the current administrator's default owner differs from SYSTEM.
        if ([IO.Path]::GetFileName($Path) -in @("portable-agent.ps1","RigPilotAgentUpdater.ps1")) {
            $Acl = Get-Acl -LiteralPath $Path
            $Acl.SetOwner([Security.Principal.SecurityIdentifier]::new("S-1-5-32-544"))
            Set-Acl -LiteralPath $Temp -AclObject $Acl
            Assert-Boundary $Temp
        }
        [IO.File]::Replace($Temp,$Path,$Discard,$false)
        [IO.File]::Delete($Discard)
    }
    else { [IO.File]::Move($Temp,$Path) }
    if ((Get-Digest $Path) -cne $Digest) { throw "Published file digest mismatch." }
}

function Set-ProgramFiles($Txn,[bool]$Restore) {
    $Count = @($Txn.entries).Count
    for ($Step=0; $Step -lt $Count; $Step++) {
        # Restore the launcher last, keeping the v2 startup barrier until
        # every other previous file and the original pointer are in place.
        $Index = if ($Restore) { $Count-1-$Step } else { $Step }
        $Entry = $Txn.entries[$Index]
        $Path = Get-Target $Entry.name
        $Current = Get-TargetHash $Path
        $From = if ($Restore) { $Entry.new } else { $Entry.old }
        $To = if ($Restore) { $Entry.old } else { $Entry.new }
        if ($Current -ceq $To) { continue }
        if ($Current -cne $From) { throw "A transaction target changed independently. Retaining recovery files." }
        if (-not $To) {
            if (-not $Restore -and $Entry.name -cne "data/active-agent.json") { throw "Unexpected removal target." }
            [IO.File]::Delete($Path)
            continue
        }
        $Source = if ($Restore) { Join-Path $Backup ([string]$Index) }
                  elseif ($Entry.name -ceq "data/agent-update-ready.json") { Join-Path $New "ready.json" }
                  else { Join-Payload $New $Entry.name }
        Copy-VerifiedFile $Source $Path $To
    }
}

function Assert-InstalledPackage {
    foreach ($Name in $Package.files.Keys) {
        if ((Get-TargetHash (Get-Target $Name)) -cne $Package.files[$Name]) { throw "Installed program failed final verification." }
    }
    if (Test-Path -LiteralPath (Join-Path $Data "active-agent.json")) { throw "Unexpected pointer during local activation." }
    Assert-Ready
}

function Read-Transaction {
    Assert-Plain $Work $true
    Assert-Boundary $Work $true $false
    $Txn = Read-Document $Journal 2MB
    if ($Txn.schema_version -ne 1 -or $Txn.id -cnotmatch '^[a-f0-9]{32}$' -or
        $Txn.kit -cne $ExpectedZip -or $Txn.identity -cne (Assert-Installation) -or
        $Txn.relative -cnotmatch '^(versions/[0-9]+\.[0-9]+\.[0-9]+/)?RigPilotAgent\.exe$' -or
        $Txn.previous_hash -cnotmatch '^[0-9a-f]{64}$' -or
        $Txn.had_recovery -isnot [bool] -or $Txn.was_running -isnot [bool] -or
        $Txn.phase -notin @("preparing","prepared","switching","trial","restoring","restored","committed")) {
        throw "The saved transaction cannot be verified for this kit and identity."
    }
    $Seen = @{}
    foreach ($Entry in $Txn.entries) {
        $null = Get-Target $Entry.name
        if ($Seen.ContainsKey($Entry.name) -or $Entry.old -cnotmatch '^([a-f0-9]{64})?$' -or
            $Entry.new -cnotmatch '^([a-f0-9]{64})?$' -or
            ($Package.files.ContainsKey($Entry.name) -and $Entry.new -cne $Package.files[$Entry.name])) {
            throw "Unsafe recovery plan."
        }
        $Seen[$Entry.name] = $true
    }
    return $Txn
}

function Remove-WorkFiles([string]$Parent) {
    # Only the private, verified transaction tree is disposable. No wildcard
    # targets, recursive deletion across links, or traversal of data/versions.
    Assert-Plain $Parent $true
    foreach ($Path in @([IO.Directory]::EnumerateFileSystemEntries($Parent))) {
        if ($Path -eq $Journal) { continue }
        if ([IO.Directory]::Exists($Path)) {
            Remove-WorkFiles $Path
            [IO.Directory]::Delete($Path,$false)
        }
        else { Assert-Plain $Path; [IO.File]::Delete($Path) }
    }
}

function Complete-Transaction($Txn) {
    foreach ($Name in @("bootstrap-confirmed.json","bootstrap-maintenance.json")) {
        $Path = Join-Path $Data $Name
        if (Test-Path -LiteralPath $Path) {
            if ((Read-Document $Path).id -cne $Txn.id) { throw "Refusing to remove a different transaction's marker." }
            [IO.File]::Delete($Path)
        }
    }
    Remove-WorkFiles $Work
    [IO.File]::Delete($Journal)
    [IO.Directory]::Delete($Work,$false)
}

function Restore-Transaction {
    $Mutex = Enter-Lock $LaunchName
    try {
        $Txn = Read-Transaction
        if ($Txn.phase -in @("preparing","prepared","committed")) {
            if ($Txn.phase -eq "committed") { Assert-InstalledPackage }
            Complete-Transaction $Txn
            return
        }
        if ($Txn.phase -ne "restored") {
            Assert-Plain $Backup $true
            if ($Txn.phase -eq "trial") {
                $Candidate = Get-LiveAgent "RigPilotAgent.exe"
                if ($null -ne $Candidate) {
                    if ((Get-Digest (Join-Path $Root "RigPilotAgent.exe")) -cne $Package.files["RigPilotAgent.exe"]) {
                        throw "The candidate is no longer the verified maintenance target."
                    }
                    Stop-VerifiedAgent $Candidate
                }
            }
            else {
                $Previous = Get-LiveAgent $Txn.relative
                if ($null -ne $Previous -and $Txn.phase -eq "switching" -and
                    $Previous.Id -eq $Txn.previous_pid -and
                    $Previous.StartTime.ToUniversalTime().ToString("o") -ceq $Txn.previous_started) {
                    # The old Agent did not stop. No payload mutation preceded its exit.
                    Complete-Transaction $Txn
                    return
                }
                if ($null -ne $Previous) { throw "A process started independently during maintenance." }
            }
            $Txn.phase = "restoring"
            Write-Document $Journal $Txn
            Set-ProgramFiles $Txn $true
            Assert-Ready
            $Active = Get-ActiveInstallation
            if ($Active.relative -cne $Txn.relative -or $Active.hash -cne $Txn.previous_hash) {
                throw "Previous Agent did not pass rollback verification."
            }
            if (-not $Txn.had_recovery) { Remove-NewRecoveryTask }
            $Txn.phase = "restored"
            Write-Document $Journal $Txn
        }
    }
    finally { Exit-Lock $Mutex }
    if ($Txn.was_running -and $null -eq (Get-LiveAgent $Txn.relative)) {
        $Previous = Start-InstalledAgent $Txn.relative
        if ($Previous.HasExited) { throw "The restored Agent launcher exited." }
    }
    Complete-Transaction $Txn
    Write-Host "Previous program, startup configuration and activation pointer restored."
}

function Invoke-Maintenance([bool]$Install,[bool]$RecoverOnly) {
    $Identity = Assert-Installation
    if (Test-Path -LiteralPath $Work) {
        Assert-Plain $Work $true
        if (Test-Path -LiteralPath $Journal) {
            $Saved = Read-Transaction
            if (-not ($Install -or $RecoverOnly)) {
                throw "An interrupted transaction requires -Apply or -Rollback."
            }
            Write-Host ("Completing saved maintenance phase " + $Saved.phase)
            Restore-Transaction
        }
        elseif (@([IO.Directory]::EnumerateFileSystemEntries($Work)).Count -ne 0) {
            throw "An unrecognized local transaction directory is present."
        }
    }
    if ($RecoverOnly) { return }
    Assert-Ready
    Assert-NoConflicts
    $Active = Get-ActiveInstallation
    $Watchdog = Get-InstallationTask $true
    $Old = Get-LiveAgent $Active.relative
    $Drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($Root))
    if ($Drive.DriveType -ne [IO.DriveType]::Fixed -or $Drive.DriveFormat -ne "NTFS" -or
        $Drive.AvailableFreeSpace -lt (4 * $Package.size + 256MB)) {
        throw "Local NTFS volume or free-space check failed."
    }
    if ($Active.relative -eq "RigPilotAgent.exe" -and $Active.hash -ceq $Package.files["RigPilotAgent.exe"] -and
        (Get-Digest (Join-Path $Root "portable-agent.ps1")) -ceq $Package.files["portable-agent.ps1"] -and
        (Get-Digest (Join-Path $Root "RigPilotAgentUpdater.ps1")) -ceq $Package.files["RigPilotAgentUpdater.ps1"] -and
        $null -ne $Watchdog) {
        Assert-InstalledPackage
        Write-Host "This exact Bootstrap v2 package is already installed."
        return
    }
    Write-Host ("Verified Windows installation " + $Active.version + " and maintenance package " + $TargetVersion)
    if (-not $Install) { Write-Host "Preflight only. No changes made."; return }

    [void][IO.Directory]::CreateDirectory($Work)
    $Txn = [pscustomobject]@{
        schema_version=1; id=[guid]::NewGuid().ToString("N"); kit=$ExpectedZip; phase="preparing"
        identity=$Identity; relative=$Active.relative; previous_hash=$Active.hash
        previous_pid=0; previous_started=""; was_running=($null -ne $Old)
        had_recovery=($null -ne $Watchdog); entries=@()
    }
    if ($null -ne $Old) {
        $Txn.previous_pid = $Old.Id
        $Txn.previous_started = $Old.StartTime.ToUniversalTime().ToString("o")
    }
    Write-Document $Journal $Txn
    try {
        [void][IO.Directory]::CreateDirectory($New)
        $null = Read-Kit $New
        $VersionOutput = & (Join-Path $New "RigPilotAgent.exe") --version
        if ($LASTEXITCODE -ne 0 -or $VersionOutput -cne "RigPilot Agent $TargetVersion") {
            throw "The verified candidate failed its version preflight."
        }
        Save-Plan $Txn
        $Mutex = Enter-Lock $LaunchName
        try {
            Assert-NoConflicts
            Assert-Ready
            $Check = Get-ActiveInstallation
            $Current = Get-LiveAgent $Active.relative
            if ($Identity -cne (Assert-Installation) -or $Check.relative -cne $Active.relative -or
                $Check.hash -cne $Active.hash -or ($null -ne $Current) -ne $Txn.was_running -or
                ($null -ne $Current -and ($Current.Id -ne $Txn.previous_pid -or
                    $Current.StartTime.ToUniversalTime().ToString("o") -cne $Txn.previous_started))) {
                throw "The active installation changed during preflight."
            }
            $Txn.phase = "switching"
            Write-Document $Journal $Txn
            Stop-VerifiedAgent $Current
            Assert-NoConflicts
            if ($null -ne (Get-LiveAgent $Active.relative)) { throw "The previous Agent is still active." }
            Set-ProgramFiles $Txn $false
            Assert-InstalledPackage
            if ($Identity -cne (Assert-Installation)) { throw "Device identity changed." }
            Ensure-RecoveryTask
            Write-Document (Join-Path $Data "bootstrap-maintenance.json") (Get-Request $Txn)
            $Txn.phase = "trial"
            Write-Document $Journal $Txn
        }
        finally { Exit-Lock $Mutex }
        Write-Host "Waiting for two authenticated heartbeats from the new Agent."
        $Candidate = Start-InstalledAgent "RigPilotAgent.exe"
        Wait-Confirmation $Txn $Candidate
        $Mutex = Enter-Lock $LaunchName
        try {
            $Live = Get-LiveAgent "RigPilotAgent.exe"
            if ($null -eq $Live -or $Live.Id -ne $Candidate.Id -or $Candidate.HasExited -or
                $Identity -cne (Assert-Installation) -or -not (Test-Confirmation $Txn $Candidate)) {
                throw "Candidate or identity changed while confirming maintenance."
            }
            Assert-InstalledPackage
            if (-not $Txn.was_running) { Stop-VerifiedAgent $Live }
            $Txn.phase = "committed"
            Write-Document $Journal $Txn
        }
        finally { Exit-Lock $Mutex }
    }
    catch {
        $Problem = $_
        try { Restore-Transaction }
        catch { throw ("Maintenance failed. Recovery is incomplete. Preserve the kit and rerun -Rollback. " + $_.Exception.Message) }
        throw $Problem
    }
    Complete-Transaction $Txn
    Write-Host "Bootstrap v2 and Agent 0.9.15 verified. Original running state retained."
}

function Initialize-Paths([string]$Directory) {
    $script:Root = [IO.Path]::GetFullPath($Directory).TrimEnd('\')
    $script:Data = Join-Path $Root "data"
    $script:Work = Join-Path $Data "bootstrap-v2"
    $script:New = Join-Path $Work "new"
    $script:Backup = Join-Path $Work "previous"
    $script:Journal = Join-Path $Work "transaction.json"
    $Id = (Get-BytesDigest ($Utf8.GetBytes($Root.ToLowerInvariant()))).Substring(0,12)
    $script:LaunchName = "Global\RigPilotAgentPortableLaunch-$Id"
    $script:StartName = "RigPilotAgentPortable-$Id"
    $script:RecoveryName = "RigPilotAgentUpdateRecovery-$Id"
}

# Only this fixed entry point can select a real installation. The isolated
# test harness imports function definitions and supplies its own sandbox.
$Principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $Principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw "Run from an elevated Windows PowerShell session."
}
$Common = [Environment]::GetFolderPath([Environment+SpecialFolder]::CommonApplicationData)
if (-not [IO.Path]::IsPathRooted($Common)) { throw "Cannot resolve local ProgramData." }
$Ancestor = [IO.DirectoryInfo]::new($Common)
while ($null -ne $Ancestor) { Assert-Plain $Ancestor.FullName $true; $Ancestor = $Ancestor.Parent }
Initialize-Paths (Join-Path $Common "RigPilotAgentPortable")
if ($Kit.StartsWith($Root + '\',[StringComparison]::OrdinalIgnoreCase) -or $Kit -eq $Root) {
    throw "Extract the maintenance kit separately from the protected installation."
}
Import-Module ScheduledTasks -ErrorAction Stop
$Migration = Enter-Lock "Global\RigPilotAgentPortableMigrationV1" 0
try {
    $Package = Read-Kit
    Invoke-Maintenance ([bool]$Apply) ([bool]$Rollback)
}
finally { Exit-Lock $Migration }
