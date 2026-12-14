<#
  dsh-plugins bootstrap: file-level installation for a fresh DSH machine.

  What it does:
    - checks the prerequisites (Node 20+, the .NET Framework compiler, the clone);
    - builds the browser-bridge native host from source (never registers it);
    - writes $DSH_HOME/AGENTS.md from bootstrap/AGENTS.md, substituting the two
      machine paths (placeholders __MEMORY_ROOT__ and __DSH_HOME__);
    - optionally copies the custom skills into $DSH_HOME/.dsh/skills (merge only);
    - merges the UI/skin/locale sections into the profile's cordis.patch.yml,
      appending only ids that are absent, with a backup.

  What it never does:
    - install plugins or touch package.json / node_modules (that is the agent's
      plugin_manager step, see bootstrap/INSTALL.md);
    - write the native-messaging registry key, load the browser extension, restart
      DSH, or touch the browser profile;
    - write credentials, delete user files, or overwrite without -Force.

  Usage:
    powershell -ExecutionPolicy Bypass -File bootstrap/install.ps1
    powershell -ExecutionPolicy Bypass -File bootstrap/install.ps1 -DryRun
    powershell -ExecutionPolicy Bypass -File bootstrap/install.ps1 -Force -WithSkills

  Exit code 0 means every file operation it attempted succeeded.
#>
[CmdletBinding()]
param(
  [string]$ClonePath,
  [string]$DshHome = $env:DSH_HOME,
  [string]$ProfileName = $env:DSH_PROFILE,
  [string]$MemoryRoot,
  [switch]$WithSkills,
  [switch]$NoProfile,
  [switch]$SkipBuild,
  [switch]$Force,
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$problems = New-Object System.Collections.Generic.List[string]

function Step([string]$message) {
  Write-Host ''
  Write-Host ('== ' + $message)
}

function Note([string]$message) {
  Write-Host ('   ' + $message)
}

function Warn([string]$message) {
  Write-Host ('   ! ' + $message) -ForegroundColor Yellow
  [void]$problems.Add($message)
}

function Normalize([string]$path) {
  return ($path -replace '\\', '/').TrimEnd('/')
}

function Copy-Merge([string]$source, [string]$destination, [string]$label) {
  if (-not (Test-Path $source)) { Warn ($label + ': source missing: ' + $source); return }
  $files = Get-ChildItem $source -Recurse -File
  if ($DryRun) { Note ('[dry] merge ' + $files.Count + ' files into ' + $destination); return }
  New-Item -ItemType Directory -Force -Path $destination | Out-Null
  Copy-Item (Join-Path $source '*') $destination -Recurse -Force
  Note ('merged ' + $files.Count + ' files into ' + $destination)
}

# ---- resolve and check the environment -------------------------------------

if (-not $ClonePath) {
  # $PSScriptRoot is the bootstrap directory; the repository root is its parent.
  $ClonePath = Split-Path -Parent $PSScriptRoot
}
if (-not (Test-Path $ClonePath)) { throw ('clone not found: ' + $ClonePath) }
$clone = (Resolve-Path $ClonePath).Path
$bootstrap = Join-Path $clone 'bootstrap'
$instructionsTemplate = Join-Path $bootstrap 'AGENTS.template.md'
if (-not (Test-Path $instructionsTemplate)) {
  throw ('bootstrap payload not found under ' + $bootstrap + ' (expected AGENTS.template.md)')
}
if (-not $DshHome) { throw 'DSH_HOME is not set in this shell; pass -DshHome <path>' }
if (-not (Test-Path $DshHome)) { throw ('DSH_HOME does not exist: ' + $DshHome) }
if (-not $ProfileName) { $ProfileName = 'desktop' }
$profileDir = Join-Path $DshHome ('profiles/' + $ProfileName)
if (-not $MemoryRoot) { $MemoryRoot = Join-Path $env:USERPROFILE 'Documents\Codex\personal-knowledge' }

Write-Host 'dsh-plugins bootstrap'
Note ('clone      : ' + $clone)
Note ('DSH_HOME   : ' + $DshHome)
Note ('profile    : ' + $ProfileName + '  (' + $profileDir + ')')
Note ('memory root: ' + $MemoryRoot)
if ($DryRun) { Note 'mode       : DRY RUN, nothing is written' }

Step 'prerequisites'
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
  Warn 'node.exe is not on PATH'
} else {
  $nodeVersion = (& node -v).Trim()
  if ($nodeVersion -match '^v(\d+)\.') {
    if ([int]$Matches[1] -lt 20) { Warn ('node ' + $nodeVersion + ' is older than 20') } else { Note ('node ' + $nodeVersion) }
  }
}
$bridge = Join-Path $clone 'dsh-browser-bridge'
foreach ($required in @('bridge.mjs', 'build.ps1', 'install-host.ps1', 'check.ps1', 'extension/manifest.json', 'host/NativeHost.cs')) {
  $path = Join-Path $bridge $required
  if (-not (Test-Path $path)) { Warn ('bridge file missing: ' + $required) }
}
$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not $SkipBuild -and -not (Test-Path $csc)) { Warn ('C# compiler not found: ' + $csc + ' (pass -SkipBuild to skip the host build)') }
foreach ($file in @('artifact-panes/package.json', 'dsh-computer-use/package.json', 'dsh-browser-bridge/plugin/package.json')) {
  if (-not (Test-Path (Join-Path $clone $file))) { Warn ('package missing: ' + $file) }
}

# ---- build the native host (registration stays with the user) --------------

Step 'browser-bridge native host'
$hostExe = Join-Path $bridge 'host/NativeHost.exe'
if ($SkipBuild) {
  Note 'skipped (-SkipBuild)'
} elseif (-not $DryRun) {
  & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $bridge 'build.ps1')
  if (-not (Test-Path $hostExe)) { Warn 'build did not produce host/NativeHost.exe' } else { Note ('built ' + $hostExe) }
} else {
  Note ('[dry] would run ' + (Join-Path $bridge 'build.ps1'))
}

# ---- agent instructions ----------------------------------------------------

Step 'harness instructions ($DSH_HOME/AGENTS.md)'
$template = Get-Content $instructionsTemplate -Raw
$rendered = $template.Replace('__MEMORY_ROOT__', (Normalize $MemoryRoot)).Replace('__DSH_HOME__', (Normalize $DshHome))
$instructions = Join-Path $DshHome 'AGENTS.md'
if (Test-Path $instructions) {
  $existing = Get-Content $instructions -Raw
  if ($existing -eq $rendered) {
    Note 'already identical, nothing to do'
  } elseif ($DryRun) {
    Note ('[dry] would back up and replace the existing file (' + $existing.Length + ' -> ' + $rendered.Length + ' chars); -Force required')
  } elseif (-not $Force) {
    Warn 'AGENTS.md exists and differs; pass -Force to replace it (a timestamped backup is written first)'
  } else {
    $backup = $instructions + '.' + $stamp + '.bak'
    Copy-Item $instructions $backup
    Set-Content -Path $instructions -Value $rendered -NoNewline -Encoding utf8
    Note ('backup: ' + $backup)
    Note 'replaced with the bootstrap version'
  }
} elseif ($DryRun) {
  Note ('[dry] would write ' + $rendered.Length + ' chars')
} else {
  Set-Content -Path $instructions -Value $rendered -NoNewline -Encoding utf8
  Note ('written: ' + $instructions)
}

# ---- custom skills (opt-in) ------------------------------------------------

Step 'custom skills'
if (-not $WithSkills) {
  Note 'skipped (pass -WithSkills to install them; they need the knowledge-base vault)'
} else {
  $skillsTarget = Join-Path $DshHome '.dsh/skills'
  $skillsSource = Join-Path $bootstrap 'skills'
  if (-not (Test-Path $skillsSource)) {
    Warn 'bootstrap/skills is missing'
  } else {
    Copy-Merge $skillsSource $skillsTarget 'skills'
    Note 'the kb-* skills call the vault scripts, not a copy inside DSH_HOME'
  }
}

# ---- profile UI layer ------------------------------------------------------

Step ('profile UI layer: ' + (Join-Path $profileDir 'cordis.patch.yml'))
if ($NoProfile) {
  Note 'skipped (-NoProfile)'
} else {
  $patchPath = Join-Path $profileDir 'cordis.patch.yml'
  $source = Get-Content (Join-Path $bootstrap 'profile/cordis.patch.yml')
  # Split the source into top-level entries; comments are dropped here.
  $sourceBlocks = New-Object System.Collections.ArrayList
  $current = $null
  foreach ($line in $source) {
    if ($line -match '^- id:\s*(\S+)\s*$') {
      if ($null -ne $current) { [void]$sourceBlocks.Add(($current -join "`n")) }
      $current = @($line)
    } elseif ($null -ne $current -and $line -match '^\s') {
      $current += $line
    }
  }
  if ($null -ne $current) { [void]$sourceBlocks.Add(($current -join "`n")) }

  $existingIds = @()
  $existingText = ''
  if (Test-Path $patchPath) {
    $existingText = Get-Content $patchPath -Raw
    $existingIds = [regex]::Matches($existingText, '(?m)^- id:\s*(\S+)\s*$') | ForEach-Object { $_.Groups[1].Value }
  }
  $missing = @()
  foreach ($block in $sourceBlocks) {
    $id = [regex]::Match($block, '^- id:\s*(\S+)').Groups[1].Value
    if ($existingIds -notcontains $id) { $missing += $id }
  }
  if ($missing.Count -eq 0) {
    Note 'every section is already present, nothing to add'
  } elseif ($DryRun) {
    Note ('[dry] would append: ' + ($missing -join ', '))
  } else {
    if (Test-Path $patchPath) {
      $backup = $patchPath + '.' + $stamp + '.bak'
      Copy-Item $patchPath $backup
      Note ('backup: ' + $backup)
    }
    $blocksToAdd = @()
    foreach ($block in $sourceBlocks) {
      $id = [regex]::Match($block, '^- id:\s*(\S+)').Groups[1].Value
      if ($missing -contains $id) { $blocksToAdd += $block }
    }
    $body = ($blocksToAdd -join "`n`n")
    $trimmed = $existingText.TrimEnd()
    $header = '# UI, skin and locale layer copied by bootstrap/install.ps1.' + "`n" + '# Bundles are installed separately (bootstrap/profile/plugins.txt).' + "`n`n"
    if ($trimmed) { $appended = $trimmed + "`n`n" + $body + "`n" }
    else { $appended = $header + $body + "`n" }
    [System.IO.File]::WriteAllText($patchPath, $appended, (New-Object System.Text.UTF8Encoding($false)))
    Note ('appended: ' + ($missing -join ', '))
  }
}

# ---- what remains for the user --------------------------------------------

Step 'remaining steps (user actions)'
Note ('1. chrome://extensions -> Developer mode -> Load unpacked -> ' + (Join-Path $bridge 'extension'))
Note ('2. powershell -ExecutionPolicy Bypass -File ' + (Join-Path $bridge 'install-host.ps1') + '   (writes the HKCU native-messaging registration)')
Note '3. install the bundles from bootstrap/profile/plugins.txt with the agent, then restart DSH'
Note ('verify afterwards: powershell -ExecutionPolicy Bypass -File ' + (Join-Path $bridge 'check.ps1') + '   (expect "all checks passed")')

if ($problems.Count -gt 0) {
  Step 'warnings'
  foreach ($problem in $problems) { Warn $problem }
  exit 1
}
Write-Host ''
Write-Host 'bootstrap file steps finished.'
exit 0
