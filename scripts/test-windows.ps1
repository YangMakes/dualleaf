# The smoke test creates a fresh sample profile on an ephemeral Windows runner.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne "true") { throw "Run on a clean GitHub-hosted Windows runner only" }
$installer = (Resolve-Path 'dist/win/DualLeaf-x64-setup.exe').Path
$destination = Join-Path $env:LOCALAPPDATA 'Programs\DualLeaf'
$data = Join-Path $env:LOCALAPPDATA 'DualLeaf'
if ((Test-Path $destination) -or (Test-Path $data)) { throw 'A clean Windows profile is required' }
$setup = Start-Process -Wait -PassThru $installer -ArgumentList '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /SP-'
if ($setup.ExitCode -ne 0) { throw "Setup failed: $($setup.ExitCode)" }
$exe = Join-Path $destination 'DualLeaf.exe'
$node = Join-Path $destination 'node.exe'
if (!(Test-Path $node)) { throw 'Bundled runtime missing' }
$menu = Join-Path ([Environment]::GetFolderPath('Programs')) 'DualLeaf.lnk'
$lnk = (New-Object -ComObject WScript.Shell).CreateShortcut($menu)
if ($lnk.TargetPath -ne $exe) { throw "Unexpected Start menu shortcut: $($lnk.TargetPath)" }
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=19387'
$app = Start-Process $lnk.TargetPath -WorkingDirectory $env:TEMP -PassThru
try {
  node scripts/check-webview.mjs
  if ($LASTEXITCODE) { throw 'WebView2 test failed' }
  $backend = @(Get-Process -Name node | Where-Object Path -eq $node)
  if ($backend.Count -ne 1) { throw 'Expected one bundled server' }
  $app.Refresh()
  if (!$app.CloseMainWindow() -or !$app.WaitForExit(15000)) { throw 'Window did not exit' }
  if (!$backend[0].WaitForExit(5000)) { throw 'Orphan server' }
  if (Get-ChildItem $destination -Recurse -Force -Filter '.paper-workbench') { throw 'Install directory mutated' }
  $uninstall = Start-Process -Wait -PassThru "$destination\unins000.exe" -ArgumentList '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART'
  if ($uninstall.ExitCode -ne 0 -or (Test-Path $exe)) { throw 'Uninstall failed' }
  if (!(Test-Path "$data\examples\sample-paper\main.tex")) { throw 'User example removed' }
  Write-Host "Installed, launched, rendered both formats, exited and uninstalled successfully"
} finally {
  if (!$app.HasExited) {
    Get-Process -Id $app.Id | Format-List MainWindowTitle
    Stop-Process -Id $app.Id -Force
  }
}
