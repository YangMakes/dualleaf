[Setup]
AppId=DualLeaf.Windows
AppName=DualLeaf
AppVersion={#Version}
DefaultDirName={localappdata}\Programs\DualLeaf
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.19041
DisableProgramGroupPage=yes
WizardStyle=modern
SetupIconFile=..\..\dist\windows\app\DualLeaf.ico
UninstallDisplayIcon={app}\DualLeaf.exe
OutputDir=..\..\dist\windows
OutputBaseFilename=DualLeaf-Setup-x64
Compression=lzma2
SolidCompression=yes
AppMutex=Local\DualLeafDesktopSingleInstance

[Files]
Source: "..\..\dist\windows\app\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{userprograms}\DualLeaf"; Filename: "{app}\DualLeaf.exe"
Name: "{userdesktop}\DualLeaf"; Filename: "{app}\DualLeaf.exe"; Tasks: desktopicon

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; Flags: unchecked

[Run]
Filename: "{app}\DualLeaf.exe"; Description: "{cm:LaunchProgram,DualLeaf}"; Flags: postinstall nowait skipifsilent
