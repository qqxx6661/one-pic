[Setup]
AppName=One Pic
AppVersion={#Version}
AppId=local.onepic.desktop
DefaultDirName={localappdata}\Programs\One Pic
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.19041
SetupIconFile=OnePic.ico
UninstallDisplayIcon={app}\OnePic.exe
OutputDir=..\dist-win
OutputBaseFilename=OnePic-Windows-x64-Setup
Compression=lzma2/fast
SolidCompression=yes
[Tasks]
Name: "desktopicon"; Description: "Create a desktop shortcut"; Flags: unchecked
Name: "gpu"; Description: "Use DirectML for visual search when available"; Flags: unchecked
[Files]
Source: "..\dist-win\app\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
[Icons]
Name: "{group}\One Pic"; Filename: "{app}\OnePic.exe"
Name: "{group}\One Pic - Recovery"; Filename: "{app}\recovery.cmd"
Name: "{autodesktop}\One Pic"; Filename: "{app}\OnePic.exe"; Tasks: desktopicon
[Run]
Filename: "{app}\OnePic.exe"; Flags: nowait postinstall skipifsilent
[Code]
procedure CurStepChanged(CurStep: TSetupStep);
var
  StateDir: String;
begin
  if (CurStep=ssPostInstall) and WizardIsTaskSelected('gpu') then begin
    StateDir:=ExpandConstant('{localappdata}\One Pic\Data');
    ForceDirectories(StateDir);
    SaveStringToFile(StateDir+'\hardware.enabled','1',False);
  end;
end;
