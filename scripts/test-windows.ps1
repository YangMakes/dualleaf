# The smoke test creates a fresh sample profile on an ephemeral Windows runner.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne "true") { throw "Run on a clean GitHub-hosted Windows runner only" }
$wvRoot = "${env:ProgramFiles(x86)}\Microsoft\EdgeWebView\Application"
if (!(Test-Path "$wvRoot\*\msedgewebview2.exe")) {
  $setupRuntime = "$env:RUNNER_TEMP\MicrosoftEdgeWebview2Setup.exe"
  Invoke-WebRequest 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile $setupRuntime
  $signature = Get-AuthenticodeSignature $setupRuntime
  if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'CN=Microsoft Corporation') { throw 'Invalid runtime signature' }
  $runtime = Start-Process $setupRuntime -ArgumentList '/silent /install' -Wait -PassThru
  Write-Host "WebView2 bootstrapper exit code $($runtime.ExitCode)"
}
Get-Item "$wvRoot\*\msedgewebview2.exe" | Select-Object FullName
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
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--force-renderer-accessibility'
$app = Start-Process $lnk.TargetPath -WorkingDirectory $env:TEMP -PassThru
try {
  Start-Sleep 4
  Get-Process -Name msedgewebview2,node,DualLeaf -ErrorAction SilentlyContinue | Select-Object Name,Path,Id | Format-Table
  Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
  $app.Refresh()
  $w = [System.Windows.Automation.AutomationElement]::FromHandle($app.MainWindowHandle)
  function Wait-Element([string]$label, [switch]$click) {
    for ($i=0; $i -lt 40; $i++) {
      $tree = $w.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
      # The web canvas splits words across several inline accessible nodes.
      $joined = ''
      foreach ($element in $tree) {
        if (!$click) {
          $joined += $element.Current.Name
          if (($joined -replace '\s','').Contains(($label -replace '\s',''))) {
            Write-Host "WebView2 text OK: $label"
            return
          }
          continue
        }
        if ($element.Current.Name -notlike "*$label*") { continue }
        if ($click) {
          if ($element.Current.ControlType -ne [System.Windows.Automation.ControlType]::Button) { continue }
          $element.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
        }
        Write-Host "WebView2 OK: $label"
        return
      }
      Start-Sleep -Milliseconds 400
    }
    $tree | Select-Object -First 180 | ForEach-Object { Write-Host $_.Current.ControlType.ProgrammaticName $_.Current.Name }
    throw "Could not find $label"
  }
  Wait-Element '打开示例双语论文' -click
  Wait-Element 'collective memory'
  Wait-Element '集体记忆的形状'
  Wait-Element '返回' -click
  Wait-Element '打开 Word 双语示例' -click
  Wait-Element 'DOCX'
  Wait-Element 'Noisy Neighborhoods'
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
