$ErrorActionPreference = 'Stop'

Write-Host 'Building Timber & Joinery ERP Windows (.msi & .exe NSIS) Installers...' -ForegroundColor Cyan

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw 'Node.js v22+ is required.'
}
if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
    throw 'Rust toolchain (rustup / cargo) is required to compile the native Tauri Windows .msi/.exe installer.'
}

if (-not (Test-Path 'node_modules')) {
    npm install
}

npm run build

# Copy production runtime node_modules next to server.mjs if needed by Tauri resources
npx @tauri-apps/cli@2 build --bundles msi,nsis

Write-Host ''
Write-Host 'Windows installers generated under:' -ForegroundColor Green
Write-Host '  src-tauri\target\release\bundle\msi\'
Write-Host '  src-tauri\target\release\bundle\nsis\'
