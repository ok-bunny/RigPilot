# Build an interactive, standalone registration app from an accepted Windows Full ZIP.
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$Package,
    [Parameter(Mandatory=$true)][ValidatePattern('^[0-9a-fA-F]{64}$')][string]$ExpectedSha256,
    [Parameter(Mandatory=$true)][string]$OutputDirectory,
    [string]$Python = 'python.exe'
)
$ErrorActionPreference = 'Stop'
$InputFile = Get-Item -LiteralPath $Package
if ($InputFile.Name -cnotmatch '^RigPilotAgent-((?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*))-Windows-x64-Portable\.zip$') {
    throw 'Expected an official Windows x64 Full ZIP filename.'
}
$Version = $Matches[1]
$Pin = $ExpectedSha256.ToLowerInvariant()
$Dest = [IO.Directory]::CreateDirectory([IO.Path]::GetFullPath($OutputDirectory)).FullName
$Name = "RigPilotAgent-$Version-Windows-x64-Setup.exe"
$Final = Join-Path $Dest $Name
if ((Test-Path -LiteralPath $Final) -or (Test-Path -LiteralPath "$Final.sha256")) {
    throw "Output already exists: $Final"
}
$Src = Join-Path $PSScriptRoot 'registration-app'
$Verifier = Join-Path (Split-Path -Parent $PSScriptRoot) 'verify-release-artifacts.py'
$Compiler = Join-Path ([Environment]::GetFolderPath('Windows')) 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$Work = Join-Path $Dest ('.registration-build-' + [Guid]::NewGuid().ToString('N'))
[void](New-Item -ItemType Directory -Path $Work)
try {
    $Zip = Join-Path $Work $InputFile.Name
    Copy-Item -LiteralPath $InputFile.FullName -Destination $Zip
    if ((Get-FileHash -LiteralPath $Zip -Algorithm SHA256).Hash -ine $Pin) { throw 'Windows Full ZIP SHA-256 mismatch.' }
    [IO.File]::WriteAllText("$Zip.sha256", "$Pin  $($InputFile.Name)`n", [Text.Encoding]::ASCII)
    & $Python $Verifier --output-dir $Work --agent-version $Version --skip-linux --skip-controller
    if ($LASTEXITCODE -ne 0) { throw 'The embedded Windows Full package failed verification.' }
    $FirstContact = Join-Path $Work 'FirstContact.ps1'
    & (Join-Path $Src 'Build-FirstContact.ps1') -Package $Zip -OutputPath $FirstContact
    if (-not (Test-Path -LiteralPath $FirstContact -PathType Leaf)) { throw 'Missing registration adapter.' }

    # Keep the entry point's default identical to the verified delivery it installs.
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $Archive = [IO.Compression.ZipFile]::OpenRead($Zip)
    try {
        $Item = $Archive.GetEntry('RigPilotAgent-Portable/portable-agent.ps1')
        $Reader = New-Object IO.StreamReader($Item.Open())
        try { $Launcher = $Reader.ReadToEnd() } finally { $Reader.Dispose() }
    } finally { $Archive.Dispose() }
    $Defaults = @([regex]::Matches($Launcher,'(?m)^\s*\$DefaultController\s*=\s*"([^"]+)"\s*$') |
            ForEach-Object { $_.Groups[1].Value })
    if ($Defaults.Count -ne 1 -or $Defaults[0] -cne 'auto') {
        throw 'Expected an automatic controller default in the verified launcher.'
    }
    $Generated = Join-Path $Work 'GeneratedBuild.cs'
    $GeneratedText = @"
using System.Reflection;
[assembly: AssemblyTitle("RigPilot Agent Registration")]
[assembly: AssemblyProduct("RigPilot")]
[assembly: AssemblyDescription("Interactive Windows device registration")]
[assembly: AssemblyVersion("$Version.0")]
[assembly: AssemblyFileVersion("$Version.0")]
namespace RigPilot.Registration {
    internal static class GeneratedBuild {
        internal const string AgentVersion = "$Version";
        internal const string FullZipSha256 = "$Pin";
        internal const string DefaultController = "$($Defaults[0])";
    }
}
"@
    [IO.File]::WriteAllText($Generated, $GeneratedText, [Text.Encoding]::UTF8)
    $Exe = Join-Path $Work $Name
    $Options = @('/nologo','/noconfig','/langversion:5','/codepage:65001','/optimize+','/target:winexe','/platform:x64',
        "/out:$Exe", "/win32manifest:$Src\app.manifest",
        "/resource:$Zip,RigPilot.Full.zip", "/resource:$FirstContact,RigPilot.FirstContact.ps1",
        '/reference:System.dll,System.Core.dll,System.Drawing.dll,System.Windows.Forms.dll',
        '/reference:System.IO.Compression.dll,System.IO.Compression.FileSystem.dll,System.Web.Extensions.dll,System.Security.dll',
        $Generated)
    $Sources = @(Get-ChildItem -LiteralPath $Src -Filter '*.cs' -File | Sort-Object Name | ForEach-Object { $_.FullName })
    & $Compiler @Options @Sources
    if ($LASTEXITCODE -ne 0) { throw 'Windows registration app compilation failed.' }
    & $Python (Join-Path $PSScriptRoot 'verify-registration-app.py') $Exe $Zip $Pin
    if ($LASTEXITCODE -ne 0) { throw 'The compiled registration app failed payload verification.' }
    $Digest = (Get-FileHash -LiteralPath $Exe -Algorithm SHA256).Hash.ToLowerInvariant()
    [IO.File]::WriteAllText("$Exe.sha256", "$Digest  $Name`n", [Text.Encoding]::ASCII)
    [IO.File]::Move($Exe, $Final)
    [IO.File]::Move("$Exe.sha256", "$Final.sha256")
    Write-Output "Registration app: $Final"
    Write-Output "SHA-256: $Digest"
} finally {
    Remove-Item -LiteralPath $Work -Recurse -Force
}
