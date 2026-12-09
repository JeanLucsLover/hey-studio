# Hey! Studio tutorial reset (Windows desktop app).
# Puts your Hey! Studio data aside so the app opens as if it had never been used, and puts it back afterwards.
# Nothing is deleted: each set of data is moved into "%LOCALAPPDATA%\Hey! Studio saved data\<date> <label>".
# Double-click dev\tutorial-reset.cmd, or: powershell -ExecutionPolicy Bypass -File dev\tutorial-reset.ps1
# -Action Clear|Restore and -Pick <n> skip the menu; -Root replaces %LOCALAPPDATA% (for testing).
param(
  [ValidateSet('', 'Clear', 'Restore')] [string]$Action = '',
  [int]$Pick = 0,
  [string]$Root = $env:LOCALAPPDATA
)
$ErrorActionPreference = 'Stop'
$interactive = -not $Action

$app = Join-Path $Root 'Hey! Studio'                 # the program and, in its sub-folders, your mods and takes
$web = Join-Path $Root 'com.voiceguychris.heystudio' # the app's settings and list of mods
$store = Join-Path $Root 'Hey! Studio saved data'

function Get-DataParts {
  # every folder inside "Hey! Studio" is data (the installer only puts files there), plus the settings folder
  $parts = @()
  if (Test-Path -LiteralPath $app) { $parts += Get-ChildItem -LiteralPath $app -Directory }
  if (Test-Path -LiteralPath $web) { $parts += Get-Item -LiteralPath $web }
  return $parts
}

function Wait-AppClosed {
  if ($Root -ne $env:LOCALAPPDATA) { return } # a test folder: the running app doesn't use it
  while (Get-Process -Name 'hey-studio' -ErrorAction SilentlyContinue) {
    Write-Host 'Hey! Studio is open. Close it, then press Enter.' -ForegroundColor Yellow
    if (-not $interactive) { throw 'Hey! Studio is open.' }
    [void](Read-Host)
  }
}

function Save-Data([string]$label) {
  # moves the current data into a new saved set; returns its folder, or $null if there was nothing to save
  $parts = Get-DataParts
  if (-not $parts) { return $null }
  $set = Join-Path $store ((Get-Date -Format 'yyyy-MM-dd HHmm') + " $label")
  $n = 2
  while (Test-Path -LiteralPath $set) { $set = Join-Path $store ((Get-Date -Format 'yyyy-MM-dd HHmm') + " $label $n"); $n++ }
  New-Item -ItemType Directory -Path $set | Out-Null
  foreach ($p in $parts) {
    $to = if ($p.FullName -eq $web) { Join-Path $set 'settings' } else { Join-Path $set $p.Name }
    [System.IO.Directory]::Move($p.FullName, $to) # a rename: fails rather than copying if something is in use
  }
  return $set
}

function Restore-Data([string]$set) {
  foreach ($d in Get-ChildItem -LiteralPath $set -Directory) {
    $to = if ($d.Name -eq 'settings') { $web } else { Join-Path $app $d.Name }
    if (-not (Test-Path -LiteralPath $app)) { New-Item -ItemType Directory -Path $app | Out-Null }
    [System.IO.Directory]::Move($d.FullName, $to)
  }
  Remove-Item -LiteralPath $set # now empty
}

function Get-SavedSets {
  if (-not (Test-Path -LiteralPath $store)) { return @() }
  return @(Get-ChildItem -LiteralPath $store -Directory | Sort-Object Name -Descending)
}

if (-not $Action) {
  Write-Host ''
  Write-Host 'Hey! Studio tutorial reset' -ForegroundColor Cyan
  Write-Host '  1  Start fresh: put my data aside so Hey! Studio opens like it has never been used'
  Write-Host '  2  Bring my data back'
  Write-Host '  Enter on its own to cancel'
  $Action = switch (Read-Host 'Choose') { '1' { 'Clear' } '2' { 'Restore' } default { '' } }
  if (-not $Action) { exit }
}

Wait-AppClosed

if ($Action -eq 'Clear') {
  $set = Save-Data 'my data'
  if ($set) { Write-Host "Done. Your data is saved in:`n  $set`nOpen Hey! Studio: it starts at Setup, like a first run." -ForegroundColor Green }
  else { Write-Host 'There was no Hey! Studio data to put aside: it already opens like a first run.' -ForegroundColor Green }
}
else {
  $sets = Get-SavedSets
  if (-not $sets) { Write-Host "No saved data found in $store" -ForegroundColor Yellow }
  else {
    if (-not $Pick) {
      Write-Host 'Saved data (newest first):'
      for ($i = 0; $i -lt $sets.Count; $i++) { Write-Host ('  {0}  {1}' -f ($i + 1), $sets[$i].Name) }
      $answer = Read-Host 'Number to bring back (Enter for 1)'
      $Pick = if ($answer) { [int]$answer } else { 1 }
    }
    if ($Pick -lt 1 -or $Pick -gt $sets.Count) { throw "There is no saved data number $Pick." }
    $chosen = $sets[$Pick - 1].FullName
    # whatever is there now (say, the tutorial's mod) is saved too, so nothing is lost
    $now = Save-Data 'from the tutorial'
    Restore-Data $chosen
    Write-Host "Done. Brought back: $(Split-Path $chosen -Leaf)" -ForegroundColor Green
    if ($now) { Write-Host "What was there before is saved as: $(Split-Path $now -Leaf)" }
  }
}
if ($interactive) { [void](Read-Host 'Press Enter to close') }
