<#
  The owner's personal layer for another Windows PC of their own. The plugins
  themselves are installed by bootstrap/dsh-plugins.mjs; a work computer needs only
  those.

  What it does:
    - writes $DSH_HOME/AGENTS.md from bootstrap/AGENTS.template.md with the two
      machine paths filled in (__MEMORY_ROOT__ and __DSH_HOME__);
    - with -WithSkills copies the custom skills into $DSH_HOME/.dsh/skills;
    - adds the UI, skin and locale sections to the profile's cordis.patch.yml,
      only ids that are absent, with a backup.

  It never writes credentials, never deletes user files, and overwrites AGENTS.md
  only with -Force, after a backup.

  Usage:
    powershell -ExecutionPolicy Bypass -File bootstrap/personal-layer.ps1 -DryRun
    powershell -ExecutionPolicy Bypass -File bootstrap/personal-layer.ps1 [-Force] [-WithSkills]
#>
[CmdletBinding()]
param(
  [string]$ClonePath,
  [string]$DshHome = $env:DSH_HOME,
  [string]$ProfileName = $env:DSH_PROFILE,
  [string]$MemoryRoot,
  [switch]$WithSkills,
  [switch]$NoProfile,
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
  foreach ($file in $files) {
    $target = Join-Path $destination $file.FullName.Substring($source.Length).TrimStart('\', '/')
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $target) | Out-Null
    $text = [System.IO.File]::ReadAllText($file.FullName).Replace('__MEMORY_ROOT__', (Normalize $MemoryRoot))
    [System.IO.File]::WriteAllText($target, $text, (New-Object System.Text.UTF8Encoding($false)))
  }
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
if (-not $MemoryRoot) { $MemoryRoot = Join-Path $env:USERPROFILE 'Documents\knowledge-base' }

Write-Host 'personal layer'
Note ('clone      : ' + $clone)
Note ('DSH_HOME   : ' + $DshHome)
Note ('profile    : ' + $ProfileName + '  (' + $profileDir + ')')
Note ('memory root: ' + $MemoryRoot)
if ($DryRun) { Note 'mode       : DRY RUN, nothing is written' }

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
  $skillsSource = Join-Path $bootstrap 'personal-skills'
  if (-not (Test-Path $skillsSource)) {
    Warn 'bootstrap/personal-skills is missing'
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
    $header = '# UI, skin and locale layer copied by bootstrap/personal-layer.ps1.' + "`n" + '# Bundles are installed separately (bootstrap/profile/plugins.txt).' + "`n`n"
    if ($trimmed) { $appended = $trimmed + "`n`n" + $body + "`n" }
    else { $appended = $header + $body + "`n" }
    [System.IO.File]::WriteAllText($patchPath, $appended, (New-Object System.Text.UTF8Encoding($false)))
    Note ('appended: ' + ($missing -join ', '))
  }
}

if ($problems.Count -gt 0) {
  Step 'warnings'
  foreach ($problem in $problems) { Warn $problem }
  exit 1
}
Write-Host ''
Write-Host 'Finished. Plugins: node bootstrap/dsh-plugins.mjs install'
exit 0
