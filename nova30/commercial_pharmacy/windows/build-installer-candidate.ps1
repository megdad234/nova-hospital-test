# Build an explicitly UNVERIFIED candidate; never publish as a final installer.
[CmdletBinding()]
param(
  [Parameter(Mandatory=$true)][string]$SourceRoot,
  [Parameter(Mandatory=$true)][string]$InnoCompiler
)
$ErrorActionPreference = 'Stop'
if ($env:NOVA_COMMERCIAL_ALLOW_UNVERIFIED_INSTALLER -ne 'YES') { throw 'Unverified installer build requires explicit acknowledgement' }
if (!(Test-Path -LiteralPath $InnoCompiler -PathType Leaf)) { throw 'Inno Setup compiler missing' }
& (Join-Path $PSScriptRoot 'validate-installer-inputs.ps1') -SourceRoot $SourceRoot

$payload = Join-Path $SourceRoot 'dist\commercial'
& (Join-Path $PSScriptRoot 'check-runtime-payload.ps1') -InstallRoot $payload
if ($LASTEXITCODE -ne 0) { throw 'Standalone runtime payload is not ready' }
$spec = Join-Path $PSScriptRoot 'commercial-pharmacy-installer.iss'
Push-Location $PSScriptRoot
try {
  & $InnoCompiler $spec
  if ($LASTEXITCODE -ne 0) { throw 'Inno Setup candidate build failed' }
} finally {
  Pop-Location
}
Write-Host 'COMMERCIAL_INSTALLER_CANDIDATE_ONLY_RELEASE_GATE_REQUIRED'

