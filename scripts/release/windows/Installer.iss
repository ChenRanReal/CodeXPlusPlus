[Setup]
AppId={{8A7B4E80-A650-4D47-9D05-8D4D7F13E67E}
AppName=codexplus
AppVersion={#ProductVersion}
AppPublisher=codexplus
DefaultDirName={localappdata}\Programs\codexplus
DefaultGroupName=codexplus
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir={#OutputDir}
OutputBaseFilename={#OutputBaseFilename}
Compression=lzma
SolidCompression=yes
WizardStyle=modern
WizardImageFile=wizard-banner.bmp
WizardSmallImageFile=wizard-small.bmp
WizardImageStretch=yes
UninstallDisplayName=codexplus
SetupIconFile=..\..\..\crates\launcher\assets\codexplus.ico
UninstallDisplayIcon={app}\bin\codexplus-start.exe

#if Architecture == "x64"
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
#else
ArchitecturesAllowed=arm64
ArchitecturesInstallIn64BitMode=arm64
#endif

[Files]
; Extract the new helper before touching an existing installation, including older versions.
Source: "{#PayloadRoot}\libexec\codexplus-updater.exe"; DestName: "codexplus-install-helper.exe"; Flags: dontcopy
; Includes libexec\codexplus-shell.exe when present in the payload.
Source: "{#PayloadRoot}\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion

[Icons]
Name: "{userdesktop}\codexplus"; Filename: "{app}\bin\codexplus-start.exe"; WorkingDir: "{app}"
Name: "{userprograms}\codexplus"; Filename: "{app}\bin\codexplus-start.exe"; WorkingDir: "{app}"
Name: "{userprograms}\codexplus console"; Filename: "{app}\bin\codexplus-start.exe"; Parameters: "--console"; WorkingDir: "{app}"

[Dirs]
Name: "{app}"

[UninstallRun]
Filename: "{app}\bin\codexplus.exe"; Parameters: "stop"; Flags: runhidden; RunOnceId: "StopCodexplusServices"
Filename: "{app}\bin\codexplus.exe"; Parameters: "autostart off"; Flags: runhidden; RunOnceId: "DisableCodexplusAutostart"
Filename: "{app}\bin\codexplus.exe"; Parameters: "autostart app-off"; Flags: runhidden; RunOnceId: "DisableCodexplusAppLogin"

[UninstallDelete]
Type: filesandordirs; Name: "{app}"

[Messages]
UninstalledAll=%1 was successfully removed from your computer.%n%nTailscale Serve configuration is still retained. Run "tailscale serve status" to check it. If the HTTPS 443 root path points to codexplus, remove only that path with "tailscale serve --https=443 --set-path=/ off" (use the actual HTTPS port if different).

[Code]
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ResultCode: Integer;
begin
  Result := '';
  try
    ExtractTemporaryFile('codexplus-install-helper.exe');
    { PrepareToInstall runs after Install is clicked, before the file-in-use check.
      Append a dot so even a drive-root destination has no trailing argument backslash. }
    if not ExecAndLogOutput(
      ExpandConstant('{tmp}\codexplus-install-helper.exe'),
      'prepare-install --install-root ' + AddQuotes(AddBackslash(ExpandConstant('{app}')) + '.'),
      ExpandConstant('{tmp}'), SW_HIDE, ewWaitUntilTerminated, ResultCode, nil) then
      Result := 'Could not start codexplus installation preparation: ' + SysErrorMessage(ResultCode)
    else if ResultCode <> 0 then begin
      Log(Format('codexplus installation preparation failed with exit code %d', [ResultCode]));
      Result := 'Could not close the running codexplus installation. Close codexplus and try again.';
    end;
  except
    Result := 'Could not prepare codexplus installation: ' + GetExceptionMessage;
  end;
end;
