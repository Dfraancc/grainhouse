; Inno Setup script: the Windows app into Program Files and the Resolve node into the common OFX folder.
; Build: iscc installer-win\Grainhouse.iss   with GH_VERSION set; expects app-win\publish and build-ofx\Grainhouse.ofx.bundle.
#define AppVer GetEnv("GH_VERSION")
[Setup]
AppId={{8C6B0E52-5B1D-4F0B-9A55-6A1F1E2C7D11}
AppName=Grainhouse
AppVersion={#AppVer}
AppPublisher=Grainhouse
DefaultDirName={autopf}\Grainhouse
DefaultGroupName=Grainhouse
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=..\dist
OutputBaseFilename=Grainhouse-{#AppVer}-Windows
Compression=lzma2
SolidCompression=yes
UninstallDisplayIcon={app}\Grainhouse.exe
SetupIconFile=..\app-win\Grainhouse.ico
WizardStyle=modern

[Files]
Source: "..\app-win\publish\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion
Source: "..\build-ofx\Grainhouse.ofx.bundle\*"; DestDir: "{commoncf64}\OFX\Plugins\Grainhouse.ofx.bundle"; Flags: recursesubdirs createallsubdirs ignoreversion

[Icons]
Name: "{autoprograms}\Grainhouse"; Filename: "{app}\Grainhouse.exe"

[Run]
Filename: "{app}\Grainhouse.exe"; Description: "Open Grainhouse"; Flags: nowait postinstall skipifsilent
