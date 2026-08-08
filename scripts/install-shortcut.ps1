# Creates a "LoL Coach" shortcut on the Desktop and in the Start Menu.
# The shortcut launches Electron directly (no terminal window), which boots the
# server itself — so there is nothing else to start.

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$electron = Join-Path $root "node_modules\electron\dist\electron.exe"
$icon = Join-Path $root "build\icon.ico"

if (-not (Test-Path $electron)) {
    throw "Electron not found at $electron. Run 'npm install' first."
}
if (-not (Test-Path $icon)) {
    Write-Host "Icon missing, generating it..."
    & node (Join-Path $root "scripts\make-icon.cjs")
}

$shell = New-Object -ComObject WScript.Shell
$targets = @(
    [IO.Path]::Combine([Environment]::GetFolderPath("Desktop"), "LoL Coach.lnk"),
    [IO.Path]::Combine([Environment]::GetFolderPath("StartMenu"), "Programs", "LoL Coach.lnk")
)

foreach ($target in $targets) {
    $dir = Split-Path -Parent $target
    if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    $sc = $shell.CreateShortcut($target)
    $sc.TargetPath = $electron
    $sc.Arguments = '"' + $root + '"'
    $sc.WorkingDirectory = $root
    $sc.IconLocation = $icon
    $sc.Description = "Personal League of Legends coaching dashboard"
    $sc.WindowStyle = 1
    $sc.Save()
    Write-Host "Created $target"
}

Write-Host ""
Write-Host "Done. Double-click 'LoL Coach' on your Desktop to launch."
