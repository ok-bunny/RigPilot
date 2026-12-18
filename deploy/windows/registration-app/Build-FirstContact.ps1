[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$Package,
    [Parameter(Mandatory=$true)][string]$OutputPath
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$Zip = [IO.Compression.ZipFile]::OpenRead([IO.Path]::GetFullPath($Package))
try {
    $Entry = $Zip.GetEntry('RigPilotAgent-Portable/portable-agent.ps1')
    if ($null -eq $Entry) { throw 'The Full ZIP has no portable launcher.' }
    $Reader = [IO.StreamReader]::new($Entry.Open(), [Text.Encoding]::UTF8, $true)
    try { $Source = $Reader.ReadToEnd() } finally { $Reader.Dispose() }
} finally { $Zip.Dispose() }

# Compile the existing first-contact functions into a separate resource. No
# runtime script is patched or evaluated, and the Full ZIP is never changed.
$Tokens = $null
$Errors = $null
$Ast = [Management.Automation.Language.Parser]::ParseInput($Source,[ref]$Tokens,[ref]$Errors)
if ($Errors.Count) { throw 'The source launcher has a parse error.' }
$Functions = @{}
foreach ($Item in $Ast.EndBlock.Statements) {
    if ($Item -is [Management.Automation.Language.FunctionDefinitionAst]) {
        $Functions.Add($Item.Name, $Item)
    }
}
$Needed = @{}
function Add-FunctionClosure([string]$Name) {
    if ($Needed.ContainsKey($Name)) { return }
    if (-not $Functions.ContainsKey($Name)) { throw "Missing portable function: $Name" }
    $Function = $Functions[$Name]
    $Needed.Add($Name,$true)
    foreach ($Call in $Function.Body.FindAll({
        param($Node)
        $Node -is [Management.Automation.Language.CommandAst]
    }, $true)) {
        $Callee = $Call.GetCommandName()
        if ($Callee -and $Functions.ContainsKey($Callee)) { Add-FunctionClosure $Callee }
    }
}
foreach ($Name in @('Initialize-PortableEnrollment','Assert-PortableEnrolledIdentityReady',
        'Get-PortableIdentity','Enter-PortableLaunchMutex','Exit-PortableLaunchMutex','Get-OwnedAgentProcesses')) {
    Add-FunctionClosure $Name
}
foreach ($Required in @('Invoke-PortableEnrollmentAttempt','Invoke-EnrollmentRecovery',
        'Invoke-InheritanceRecovery','Protect-PortableFirstContactData','Assert-PortableFirstContactDataPrivate',
        'Assert-PortableFirstContactTargetAvailable','Write-PortableConfig','Update-PortableConfig',
        'Get-PortableControllerNode')) {
    if (-not $Needed.ContainsKey($Required)) { throw "Changed first-contact contract: $Required" }
}
$Body = foreach ($Item in $Ast.EndBlock.Statements) {
    if ($Item -is [Management.Automation.Language.FunctionDefinitionAst] -and $Needed.ContainsKey($Item.Name)) {
        $Item.Extent.Text
    }
}
$Main = @'
$ErrorActionPreference = 'Stop'
Write-Output 'RIGPILOT_REGISTRATION_WORKER'
$PortableRoot = Join-Path $PSScriptRoot 'package'
$Lease = [IO.File]::Open((Join-Path $PSScriptRoot 'worker.lock'), 'Open', 'Read', 'None')
try {
    $LeaseReader = [IO.StreamReader]::new($Lease)
    if ($LeaseReader.ReadToEnd() -cne $Ticket) { throw 'This registration request was superseded.' }
    if ($InstallOnly) {
        & (Join-Path $PortableRoot 'portable-migrate.ps1') -SourceRoot $PortableRoot
        exit $LASTEXITCODE
    }
$DataDir = Join-Path $PortableRoot 'data'
$StatePath = Join-Path $DataDir 'state.json'
$ConfigPath = Join-Path $DataDir 'config.json'
$PidPath = Join-Path $DataDir 'agent.pid.json'
$AgentExe = Join-Path $PortableRoot 'RigPilotAgent.exe'
$Utf8NoBom = New-Object Text.UTF8Encoding($false)
$Enrollment = [Environment]::GetEnvironmentVariable('RIGPILOT_ENROLLMENT_TOKEN','Process')
$Replacement = [Environment]::GetEnvironmentVariable('RIGPILOT_REPLACEMENT_TOKEN','Process')
[Environment]::SetEnvironmentVariable('RIGPILOT_ENROLLMENT_TOKEN',$null,'Process')
[Environment]::SetEnvironmentVariable('RIGPILOT_REPLACEMENT_TOKEN',$null,'Process')
$LaunchMutexName = 'Global\RigPilotAgentPortableLaunch-' + (Get-PortableIdentity)
$Mutex = Enter-PortableLaunchMutex
try {
    if (@(Get-OwnedAgentProcesses).Count) { throw 'The enrollment Agent is already running.' }
    [Environment]::SetEnvironmentVariable('RIGPILOT_ENROLLMENT_TOKEN',$Enrollment,'Process')
    [Environment]::SetEnvironmentVariable('RIGPILOT_REPLACEMENT_TOKEN',$Replacement,'Process')
    $Enrollment = $Replacement = $null
    Initialize-PortableEnrollment $true
    Assert-PortableEnrolledIdentityReady
} finally {
    [Environment]::SetEnvironmentVariable('RIGPILOT_ENROLLMENT_TOKEN',$null,'Process')
    [Environment]::SetEnvironmentVariable('RIGPILOT_REPLACEMENT_TOKEN',$null,'Process')
    Exit-PortableLaunchMutex $Mutex
}
} catch {
    $Reason = $_.Exception.Message
    if ($Reason -like 'Automatic node selection failed.*') { exit 50 }
    if ($Reason -match 'superseded|already running|another .*launcher') { exit 48 }
    if ($Reason -match 'ACL|untrusted|private|permission|reparse|junction|symbolic|NTFS|ownership' -or
        $_.Exception -is [UnauthorizedAccessException]) { exit 46 }
    if ($Reason -match 'pending .*(request|contact|enrollment|inheritance)|already exists|different device|state.json exists|missing .*config') { exit 47 }
    exit 49
} finally { $Lease.Dispose() }
'@
$Parameters = 'param([Parameter(Mandatory=$true)][ValidatePattern(''^[0-9a-f]{32}$'')][string]$Ticket,[switch]$InstallOnly)'
$ScriptText = $Parameters + "`r`n" + [string]::Join("`r`n", [string[]]$Body) + "`r`n" + $Main + "`r`n"
$null = [Management.Automation.Language.Parser]::ParseInput($ScriptText,[ref]$Tokens,[ref]$Errors)
if ($Errors.Count) { throw 'The generated registration entry failed to parse.' }
[IO.File]::WriteAllText([IO.Path]::GetFullPath($OutputPath),$ScriptText,(New-Object Text.UTF8Encoding($true)))
