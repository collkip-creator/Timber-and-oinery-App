import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const distDir = path.join(rootDir, 'dist');
const outDir = path.join(distDir, 'windows-installer');
const appOutDir = path.join(outDir, 'app');

if (!fs.existsSync(path.join(distDir, 'index.html')) || !fs.existsSync(path.join(distDir, 'server.mjs'))) {
  console.error('Error: dist/index.html or dist/server.mjs missing. Run "npm run build" first.');
  process.exit(1);
}

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(appOutDir, { recursive: true });

// Copy compiled frontend & server bundle (excluding windows-installer itself)
for (const entry of fs.readdirSync(distDir)) {
  if (entry === 'windows-installer') continue;
  fs.cpSync(path.join(distDir, entry), path.join(appOutDir, entry), { recursive: true });
}

// Copy minimal runtime package.json & icon
const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const runtimePkg = {
  name: 'timber-joinery-erp',
  version: pkg.version || '1.0.0',
  private: true,
  type: 'module',
  dependencies: pkg.dependencies || {},
};
fs.writeFileSync(path.join(appOutDir, 'package.json'), JSON.stringify(runtimePkg, null, 2));

const iconSrc = path.join(rootDir, 'src-tauri', 'icons', 'icon.ico');
if (fs.existsSync(iconSrc)) {
  fs.copyFileSync(iconSrc, path.join(appOutDir, 'app.ico'));
}

const envExampleSrc = path.join(rootDir, '.env.example');
if (fs.existsSync(envExampleSrc)) {
  fs.copyFileSync(envExampleSrc, path.join(appOutDir, '.env.example'));
}

// Silent Windows VBS launcher (starts hidden Node server + opens native WebView/Edge App Window)
const launchVbs = `' Timber & Joinery ERP Windows Desktop Launcher
Option Explicit
Dim fso, shell, appDir, dataDir, dbPath, backupDir, logFile, nodeExe, cmd, edgePath, chromePath, browserExe, i, ready, http

Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

appDir = fso.GetParentFolderName(WScript.ScriptFullName) & "\\app"
dataDir = shell.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\\TimberERP\\data"
dbPath = dataDir & "\\timber_erp.db"
backupDir = dataDir & "\\backups"

If Not fso.FolderExists(shell.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\\TimberERP") Then
  fso.CreateFolder(shell.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\\TimberERP")
End If
If Not fso.FolderExists(dataDir) Then
  fso.CreateFolder(dataDir)
End If
If Not fso.FolderExists(backupDir) Then
  fso.CreateFolder(backupDir)
End If

' Check if local server is already listening on port 3000
Function IsServerReady()
  On Error Resume Next
  Dim req
  Set req = CreateObject("MSXML2.XMLHTTP")
  req.Open "GET", "http://127.0.0.1:3000/api/health", False
  req.Send
  If Err.Number = 0 And req.Status = 200 Then
    IsServerReady = True
  Else
    IsServerReady = False
  End If
  On Error GoTo 0
End Function

If Not IsServerReady() Then
  nodeExe = "node.exe"
  If fso.FileExists(appDir & "\\node.exe") Then
    nodeExe = """" & appDir & "\\node.exe"""
  End If
  shell.Environment("Process")("NODE_ENV") = "production"
  shell.Environment("Process")("PORT") = "3000"
  shell.Environment("Process")("HOST") = "127.0.0.1"
  shell.Environment("Process")("DATA_DIR") = dataDir
  shell.Environment("Process")("DB_PATH") = dbPath
  shell.Environment("Process")("BACKUP_DIR") = backupDir
  shell.CurrentDirectory = appDir
  shell.Run nodeExe & " """ & appDir & "\\server.mjs""", 0, False

  For i = 1 To 40
    WScript.Sleep 150
    If IsServerReady() Then Exit For
  Next
End If

' Prefer Microsoft Edge App Mode (built into Windows 10/11), fallback to Chrome or default browser
browserExe = ""
Dim candidates(3)
candidates(0) = shell.ExpandEnvironmentStrings("%ProgramFiles(x86)%") & "\\Microsoft\\Edge\\Application\\msedge.exe"
candidates(1) = shell.ExpandEnvironmentStrings("%ProgramFiles%") & "\\Microsoft\\Edge\\Application\\msedge.exe"
candidates(2) = shell.ExpandEnvironmentStrings("%ProgramFiles%") & "\\Google\\Chrome\\Application\\chrome.exe"
candidates(3) = shell.ExpandEnvironmentStrings("%ProgramFiles(x86)%") & "\\Google\\Chrome\\Application\\chrome.exe"

For i = 0 To 3
  If fso.FileExists(candidates(i)) Then
    browserExe = candidates(i)
    Exit For
  End If
Next

If browserExe <> "" Then
  shell.Run """" & browserExe & """ --app=http://127.0.0.1:3000 --class=TimberERP", 1, False
Else
  shell.Run "http://127.0.0.1:3000", 1, False
End If
`;
fs.writeFileSync(path.join(outDir, 'Launch-TimberERP.vbs'), launchVbs.replace(/\r?\n/g, '\r\n'));

// PowerShell installer script (installs into %LOCALAPPDATA%\Programs\TimberERP + shortcuts + Add/Remove entry)
const installPs1 = `$ErrorActionPreference = 'Stop'

$SourceDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$InstallDir = Join-Path $env:LOCALAPPDATA 'Programs\\TimberERP'
$DataDir = Join-Path $env:LOCALAPPDATA 'TimberERP\\data'
$BackupDir = Join-Path $DataDir 'backups'

Write-Host '=================================================' -ForegroundColor DarkGreen
Write-Host ' Timber & Joinery ERP - Windows Desktop Installer' -ForegroundColor Green
Write-Host '=================================================' -ForegroundColor DarkGreen
Write-Host ''

# Verify Node.js 22+ is available (required for built-in SQLite)
$NodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $NodeCmd -and -not (Test-Path (Join-Path $SourceDir 'app\\node.exe'))) {
    Write-Host 'ERROR: Node.js v22 or newer is required to run the local SQLite engine.' -ForegroundColor Red
    Write-Host 'Please install Node.js 22 LTS from https://nodejs.org/ and re-run this installer.' -ForegroundColor Yellow
    exit 1
}
if ($NodeCmd) {
    $nodeVerRaw = (& node -v).Trim()
    $major = [int]($nodeVerRaw.TrimStart('v').Split('.')[0])
    if ($major -lt 22) {
        Write-Host "ERROR: Found Node.js $nodeVerRaw, but Node.js v22+ is required for SQLite support." -ForegroundColor Red
        exit 1
    }
    Write-Host "Detected Node.js $nodeVerRaw" -ForegroundColor Gray
}

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null

Write-Host "Copying application files to $InstallDir ..."
Copy-Item -Path (Join-Path $SourceDir 'app') -Destination $InstallDir -Recurse -Force
Copy-Item -Path (Join-Path $SourceDir 'Launch-TimberERP.vbs') -Destination $InstallDir -Force
Copy-Item -Path (Join-Path $SourceDir 'Uninstall-TimberERP.ps1') -Destination $InstallDir -Force

# Install production npm dependencies offline/local if node_modules missing
$AppPath = Join-Path $InstallDir 'app'
if (-not (Test-Path (Join-Path $AppPath 'node_modules'))) {
    Write-Host 'Installing Express & Dotenv runtime dependencies...'
    Push-Location $AppPath
    & npm install --omit=dev --no-audit --no-fund
    Pop-Location
}

# Create Desktop & Start Menu shortcuts
$WshShell = New-Object -ComObject WScript.Shell
$IconPath = Join-Path $AppPath 'app.ico'
$LauncherPath = Join-Path $InstallDir 'Launch-TimberERP.vbs'

$DesktopShortcut = $WshShell.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Desktop')) 'Timber & Joinery ERP.lnk'))
$DesktopShortcut.TargetPath = 'wscript.exe'
$DesktopShortcut.Arguments = """$LauncherPath"""
$DesktopShortcut.WorkingDirectory = $InstallDir
if (Test-Path $IconPath) { $DesktopShortcut.IconLocation = $IconPath }
$DesktopShortcut.Description = 'Offline-First Timber Inventory, Sales & Manufacturing ERP'
$DesktopShortcut.Save()

$StartMenuDir = Join-Path ([Environment]::GetFolderPath('Programs')) 'Timber & Joinery ERP'
New-Item -ItemType Directory -Force -Path $StartMenuDir | Out-Null

$StartShortcut = $WshShell.CreateShortcut((Join-Path $StartMenuDir 'Timber & Joinery ERP.lnk'))
$StartShortcut.TargetPath = 'wscript.exe'
$StartShortcut.Arguments = """$LauncherPath"""
$StartShortcut.WorkingDirectory = $InstallDir
if (Test-Path $IconPath) { $StartShortcut.IconLocation = $IconPath }
$StartShortcut.Save()

$UninstShortcut = $WshShell.CreateShortcut((Join-Path $StartMenuDir 'Uninstall Timber & Joinery ERP.lnk'))
$UninstShortcut.TargetPath = 'powershell.exe'
$UninstShortcut.Arguments = "-ExecutionPolicy Bypass -File ""$InstallDir\\Uninstall-TimberERP.ps1"""
$UninstShortcut.WorkingDirectory = $InstallDir
$UninstShortcut.Save()

# Register in Windows Add or Remove Programs (HKCU per-user, no UAC prompt needed)
$RegPath = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\TimberJoineryERP'
New-Item -Path $RegPath -Force | Out-Null
Set-ItemProperty -Path $RegPath -Name 'DisplayName' -Value 'Timber & Joinery ERP'
Set-ItemProperty -Path $RegPath -Name 'DisplayVersion' -Value '1.0.0'
Set-ItemProperty -Path $RegPath -Name 'Publisher' -Value 'Highland Timber & Joinery Ltd'
Set-ItemProperty -Path $RegPath -Name 'InstallLocation' -Value $InstallDir
if (Test-Path $IconPath) { Set-ItemProperty -Path $RegPath -Name 'DisplayIcon' -Value $IconPath }
Set-ItemProperty -Path $RegPath -Name 'UninstallString' -Value "powershell.exe -ExecutionPolicy Bypass -File ""$InstallDir\\Uninstall-TimberERP.ps1"""
Set-ItemProperty -Path $RegPath -Name 'NoModify' -Value 1 -Type DWord
Set-ItemProperty -Path $RegPath -Name 'NoRepair' -Value 1 -Type DWord

Write-Host ''
Write-Host 'Installation complete!' -ForegroundColor Green
Write-Host "App folder:  $InstallDir"
Write-Host "SQLite data: $DataDir"
Write-Host 'Use the Desktop or Start Menu shortcut "Timber & Joinery ERP" to launch.'
`;
fs.writeFileSync(path.join(outDir, 'Install-TimberERP.ps1'), installPs1.replace(/\r?\n/g, '\r\n'));

const uninstallPs1 = `$ErrorActionPreference = 'SilentlyContinue'
$InstallDir = Join-Path $env:LOCALAPPDATA 'Programs\\TimberERP'
$DesktopLink = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Timber & Joinery ERP.lnk'
$StartMenuDir = Join-Path ([Environment]::GetFolderPath('Programs')) 'Timber & Joinery ERP'
$RegPath = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\TimberJoineryERP'

Write-Host 'Uninstalling Timber & Joinery ERP...' -ForegroundColor Yellow

# Stop running server if launched from install dir
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*TimberERP*' } | ForEach-Object {
    Stop-Process -Id $_.ProcessId -Force
}

if (Test-Path $DesktopLink) { Remove-Item $DesktopLink -Force }
if (Test-Path $StartMenuDir) { Remove-Item $StartMenuDir -Recurse -Force }
if (Test-Path $RegPath) { Remove-Item $RegPath -Recurse -Force }
if (Test-Path $InstallDir) { Remove-Item $InstallDir -Recurse -Force }

Write-Host 'Application removed. Your SQLite database in %LOCALAPPDATA%\\TimberERP\\data was preserved.' -ForegroundColor Green
`;
fs.writeFileSync(path.join(outDir, 'Uninstall-TimberERP.ps1'), uninstallPs1.replace(/\r?\n/g, '\r\n'));

const installBat = `@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Install-TimberERP.ps1"
if errorlevel 1 (
  echo.
  echo Installation encountered an error. Review the message above.
  pause
  exit /b 1
)
echo.
pause
`;
fs.writeFileSync(path.join(outDir, 'Install-TimberERP.bat'), installBat.replace(/\r?\n/g, '\r\n'));

const readmeTxt = `TIMBER & JOINERY ERP — WINDOWS INSTALLATION GUIDE
===================================================

OPTION 1: INSTALL DIRECTLY FROM THIS FOLDER (Windows 10 / 11)
1. Ensure Node.js v22 LTS or newer is installed on Windows (https://nodejs.org).
2. Double-click "Install-TimberERP.bat".
3. This installs the application to:
      %LOCALAPPDATA%\\Programs\\TimberERP
   and creates Desktop & Start Menu shortcuts ("Timber & Joinery ERP"),
   plus an uninstaller entry in Windows Settings > Apps.
4. Your local SQLite database and automatic backups are stored safely in:
      %LOCALAPPDATA%\\TimberERP\\data

OPTION 2: BUILD STANDALONE .MSI & .EXE (NSIS) DESKTOP INSTALLERS
From the project root on a Windows 10/11 PC with Rust + Node.js 22+:
   powershell -ExecutionPolicy Bypass -File scripts\\build-windows-msi.ps1
This outputs signed-ready Tauri installers inside:
   src-tauri\\target\\release\\bundle\\msi\\
   src-tauri\\target\\release\\bundle\\nsis\\

CLIENT LICENSING NOTE (FOR APP OWNER)
Before distributing to a client yard, set only LICENSE_PUBLIC_KEY in the
client environment (and omit APP_OWNER_MASTER_KEY / LICENSE_PRIVATE_KEY) so
client installations operate in verify-only mode and require your signed keys.
`;
fs.writeFileSync(path.join(outDir, 'README-WINDOWS.txt'), readmeTxt.replace(/\r?\n/g, '\r\n'));

console.log('Windows installer bundle created at:', outDir);
