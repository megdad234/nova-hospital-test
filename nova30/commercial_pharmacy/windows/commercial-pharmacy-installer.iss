; NOVA Pharmacy 30 — Windows installer blueprint.
; Build only after verified service-aware EXE, desktop EXE and full acceptance.
; Distinct product identity; does not install/uninstall NOVA Hospital.
#define AppName "NOVA Pharmacy 30"
#define AppVersion "0.1.0-pre-release"
#define AppExe "NOVACommercialPharmacy.exe"
#define ServerExe "NOVACommercialPharmacyServer.exe"

[Setup]
AppId={{64E13D9B-AD7F-4FFD-AB87-306E09BA7413}
AppName={#AppName}
AppVersion={#AppVersion}
DefaultDirName={autopf}\NOVA Pharmacy 30
DefaultGroupName=NOVA Pharmacy 30
OutputDir=..\..\dist\commercial-installer-candidate
OutputBaseFilename=NOVA-Pharmacy-30-Setup
PrivilegesRequired=admin
Compression=lzma2
SolidCompression=yes
DisableProgramGroupPage=yes
UninstallDisplayName={#AppName}

[Files]
Source: "..\..\dist\commercial\{#AppExe}"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\dist\commercial\{#ServerExe}"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\dist\commercial\nssm.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\dist\commercial\runtime\*"; DestDir: "{app}\runtime"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\..\dist\commercial\pharmacy\*"; DestDir: "{app}\pharmacy"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\..\dist\commercial\commercial_pharmacy\*"; DestDir: "{app}\commercial_pharmacy"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "install-commercial-service.ps1"; DestDir: "{app}\maintenance"; Flags: ignoreversion
Source: "uninstall-commercial-service.ps1"; DestDir: "{app}\maintenance"; Flags: ignoreversion
Source: "configure-lan-client.ps1"; DestDir: "{app}\maintenance"; Flags: ignoreversion
Source: "check-service-prerequisites.ps1"; DestDir: "{app}\maintenance"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\NOVA Pharmacy 30"; Filename: "{app}\{#AppExe}"
Name: "{autodesktop}\NOVA Pharmacy 30"; Filename: "{app}\{#AppExe}"; Tasks: desktopicon

[Tasks]
Name: desktopicon; Description: "Create desktop shortcut"; GroupDescription: "Additional shortcuts:"

[Run]
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File ""{app}\maintenance\install-commercial-service.ps1"" -ExecutablePath ""{app}\{#ServerExe}"" -Port 18793 -ServiceAwareExecutableConfirmed"; Flags: runhidden waituntilterminated; StatusMsg: "Starting NOVA Pharmacy 30 server..."

[UninstallRun]
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File ""{app}\maintenance\uninstall-commercial-service.ps1"" -RemoveLanFirewallRule"; Flags: runhidden waituntilterminated

; Stop only the commercial service before overwriting its locked executable.
; The post-install registration script restarts the same service identity.
[Code]
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ResultCode: Integer;
begin
  Result := '';
  if not Exec(ExpandConstant('{sys}\sc.exe'), 'query NOVACommercialPharmacy30Server', '', SW_HIDE, ewWaitUntilTerminated, ResultCode) then
    Exit;
  if ResultCode <> 0 then
    Exit;
  if not Exec(ExpandConstant('{sys}\sc.exe'), 'stop NOVACommercialPharmacy30Server', '', SW_HIDE, ewWaitUntilTerminated, ResultCode) then
  begin
    Result := 'Could not stop the commercial pharmacy service before upgrade.';
    Exit;
  end;
  Sleep(2000);
end;

