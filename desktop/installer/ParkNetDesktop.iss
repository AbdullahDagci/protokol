; ParkNet Desktop — Inno Setup kurulum script'i
; Self-contained .NET 8 WPF uygulaması (hedef PC'de .NET/VLC gerekmez).
; Per-user kurulum (admin gerekmez) → %LOCALAPPDATA%\Programs\ParkNetDesktop
; appsettings.json site'a özel olduğundan upgrade'de KORUNUR (üzerine yazılmaz).

#define MyAppName "ParkNet Desktop"
#define MyAppVersion "0.1.15"
#define MyAppPublisher "ParkNet"
#define MyAppExe "ParkNetDesktop.exe"
#define MyAppIcon "C:\Users\User\Desktop\parknet-desktop\parknet-desktop\src\ParkNetDesktop.App\parknet.ico"
#define SourceDir "C:\Users\User\Desktop\parknet-desktop\parknet-desktop\publish\app"
#define OutDir "C:\Users\User\Desktop\parknet-desktop\parknet-desktop\installer\Output"

[Setup]
AppId={{B2E1A9C4-7F3D-4A6E-9C2B-1D8E5F0A3C7B}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
DefaultDirName={localappdata}\Programs\ParkNetDesktop
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir={#OutDir}
OutputBaseFilename=ParkNetDesktop-Setup-{#MyAppVersion}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
UninstallDisplayName={#MyAppName}
UninstallDisplayIcon={app}\{#MyAppExe}
SetupIconFile={#MyAppIcon}

[Languages]
Name: "tr"; MessagesFile: "compiler:Languages\Turkish.isl"
Name: "en"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
; Tüm yayın çıktısı (runtime + VLC + SQLite) — appsettings.json HARİÇ (ayrıca, koruyarak)
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion; Excludes: "appsettings.json"
; Site config: yalnızca yoksa kopyala (upgrade'de operatörün ayarları korunur), uninstall'da silme
Source: "{#SourceDir}\appsettings.json"; DestDir: "{app}"; Flags: onlyifdoesntexist uninsneveruninstall

[Icons]
Name: "{group}\{#MyAppName}"; Filename: "{app}\{#MyAppExe}"
Name: "{group}\{cm:UninstallProgram,{#MyAppName}}"; Filename: "{uninstallexe}"
Name: "{userdesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExe}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#MyAppExe}"; Description: "{cm:LaunchProgram,{#MyAppName}}"; Flags: nowait postinstall skipifsilent
