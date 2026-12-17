# Run in a disposable Windows build environment with Python 3.12 x64,
# PyInstaller, pywin32, Inno Setup 6 and the actual NSSM binary on PATH.
[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$Nssm)
$ErrorActionPreference='Stop'
$root=$PSScriptRoot
$tools=Join-Path $root 'commercial_pharmacy/windows'
$dist=Join-Path $root 'dist/commercial'
if(Test-Path $dist){throw 'Use a clean copy of this build folder'}
if(!(Test-Path $Nssm -PathType Leaf)){throw 'NSSM executable required'}
$compiler=@("${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe","$env:ProgramFiles\Inno Setup 6\ISCC.exe") | Where-Object {Test-Path $_} | Select-Object -First 1
if(!$compiler){throw 'Inno Setup 6 is missing'}
if(!$env:RUNNER_TEMP){$env:RUNNER_TEMP=$env:TEMP}
Push-Location $root
try {
  python -B tests/test_license.py -v
  if($LASTEXITCODE -ne 0){throw 'Activation tests failed'}
  & "$tools/build-commercial-executables.ps1" -SourceRoot $root
  if($LASTEXITCODE -ne 0){throw 'Windows launchers failed'}
  & "$tools/build-embedded-runtime.ps1" -Destination (Join-Path $dist 'runtime')
  if($LASTEXITCODE -ne 0){throw 'Runtime packaging failed'}
  Copy-Item -LiteralPath $Nssm -Destination (Join-Path $dist 'nssm.exe')
  foreach ($dir in @('pharmacy','commercial_pharmacy')){
    $out=Join-Path $dist $dir
    New-Item $out -ItemType Directory -Force | Out-Null
    Get-ChildItem (Join-Path $root $dir) -File -Filter '*.py' | Copy-Item -Destination $out
  }
  foreach($folder in @('assets','static')){
    Copy-Item -LiteralPath (Join-Path $root "pharmacy/$folder") -Destination (Join-Path $dist 'pharmacy') -Recurse
  }
  $env:NOVA_COMMERCIAL_ALLOW_UNVERIFIED_INSTALLER='YES'
  & "$tools/build-installer-candidate.ps1" -SourceRoot $root -InnoCompiler $compiler
  if($LASTEXITCODE -ne 0){throw 'Inno Setup failed'}
  $result=Join-Path $root 'dist/commercial-installer-candidate/NOVA-Pharmacy-30-Setup.exe'
  if(!(Test-Path $result -PathType Leaf)){throw 'Installer missing'}
  Get-FileHash -Path $result -Algorithm SHA256
} finally {Pop-Location}
