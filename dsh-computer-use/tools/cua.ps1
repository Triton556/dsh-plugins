# What the built-in computer use of DSH lacks, for Windows: pictures of covered
# windows, OCR, recording, clipboard, starting and moving windows. It sends no
# mouse or keyboard input. Pure PowerShell + Win32 via Add-Type.
#
#   powershell -File cua.ps1 -Action windows
#   powershell -File cua.ps1 -Action shot -Window "Notepad" -Method print [-Path out.png] [-X 0 -Y 0 -Width 200 -Height 100]
#   powershell -File cua.ps1 -Action wait -Window "Setup" -Text "Finish"

param(
  [Parameter(Mandatory = $true)][ValidateSet('windows','shot','clipboard','wait','window','launch','record','video','ocr')][string]$Action,
  [string]$Path,
  [string]$Window,
  [string]$Text,
  [int]$X = 0,
  [int]$Y = 0,
  [ValidateSet('screen','print')][string]$Method = 'screen',
  [string]$LaunchArgs,
  [int]$Timeout = 8000,
  [int]$Frames = 10,
  [int]$Interval = 150,
  [ValidateSet('move','resize','min','max','normal','topmost','untopmost','park','unpark')][string]$Op = 'normal',
  [int]$Width = 0,
  [int]$Height = 0,
  [string]$TextFile,
  [string]$LaunchArgsFile,
  [switch]$Park,
  [ValidateSet('mp4','gif')][string]$Format = 'mp4',
  [int]$ProcessId = 0
)

# UTF-8 on the way out: PowerShell 5.1 defaults to the OEM code page, which
# turns any non-ASCII result (clipboard, UIA names, OCR) into question marks.
try {
  [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
  $OutputEncoding = [Console]::OutputEncoding
} catch {}
$ErrorActionPreference = 'Stop'
# Free text never travels on the command line: quotes and backticks survive any
# Windows/PowerShell argument parsing, so callers pass a UTF-8 file instead.
if ($TextFile -and (Test-Path -LiteralPath $TextFile)) {
  $Text = [System.IO.File]::ReadAllText($TextFile, [System.Text.Encoding]::UTF8)
  Remove-Item -LiteralPath $TextFile -Force -ErrorAction SilentlyContinue
}
if ($LaunchArgsFile -and (Test-Path -LiteralPath $LaunchArgsFile)) {
  $LaunchArgs = [System.IO.File]::ReadAllText($LaunchArgsFile, [System.Text.Encoding]::UTF8)
  Remove-Item -LiteralPath $LaunchArgsFile -Force -ErrorAction SilentlyContinue
}

Add-Type -AssemblyName System.Windows.Forms, System.Drawing

if (-not ('Cua.Native' -as [type])) {
  Add-Type -Namespace Cua -Name Native -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr hWnd, int cmd);
[DllImport("user32.dll")] public static extern bool SetWindowPos(System.IntPtr hWnd, System.IntPtr after, int x, int y, int cx, int cy, uint flags);
[DllImport("user32.dll")] public static extern bool GetWindowRect(System.IntPtr hWnd, out RECT r);
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
[DllImport("user32.dll")] public static extern bool PrintWindow(System.IntPtr hWnd, System.IntPtr hdc, uint flags);
[DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, System.IntPtr param);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(System.IntPtr hWnd);
[DllImport("user32.dll")] public static extern int GetWindowTextLength(System.IntPtr hWnd);
[DllImport("user32.dll")] public static extern int GetWindowText(System.IntPtr hWnd, System.Text.StringBuilder text, int max);
[DllImport("user32.dll")] public static extern int GetClassName(System.IntPtr hWnd, System.Text.StringBuilder text, int max);
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr hWnd, out uint pid);
public delegate bool EnumProc(System.IntPtr hWnd, System.IntPtr param);
[StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
'@
}

[void][Cua.Native]::SetProcessDPIAware()

function Get-WindowHandle([string]$name) {
  if (-not $name) { return [System.IntPtr]::Zero }
  # Every top-level window, so secondary windows of one process (e.g. a
  # DevTools window owned by the same Electron process) are addressable.
  $byTitle = Get-TopWindows | Where-Object { $_.title -like "*$name*" } |
    Sort-Object @{ Expression = { $_.title.Length } } | Select-Object -First 1
  if ($byTitle) { return [System.IntPtr]$byTitle.hwnd }
  $proc = Get-Process | Where-Object {
    $_.MainWindowHandle -ne 0 -and ($_.ProcessName -like "*$name*" -or $_.MainWindowTitle -like "*$name*")
  } | Select-Object -First 1
  if ($proc) { return [System.IntPtr]$proc.MainWindowHandle }
  throw "window not found: $name"
}

function New-CapturePath([string]$dir, [string]$prefix, [string]$extension = '') {
  Join-Path $dir ('{0}-{1:yyyyMMdd-HHmmss}-{2}{3}' -f $prefix, (Get-Date), [guid]::NewGuid().ToString('N'), $extension)
}

function Save-Video([string]$target, [IntPtr]$handle, [string]$format, [int]$count, [int]$intervalMs) {
  if ($handle -eq [IntPtr]::Zero) { throw '-Window or -ProcessId is required' }
  if ($count -lt 1) { throw 'VIDEO_FAILED: at least one frame is required.' }
  if ($target -and [IO.Path]::GetExtension($target) -ne ".$format") {
    throw "VIDEO_FAILED: destination must end in .$format for the requested format."
  }
  if (-not $target) { $target = New-CapturePath $env:TEMP 'dsh-cua-video' ".$format" }
  $target = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($target)
  if (Test-Path -LiteralPath $target -PathType Container) { throw 'VIDEO_FAILED: destination is a directory.' }
  $dir = New-CapturePath ([IO.Path]::GetTempPath()) 'dsh-cua-frames'
  New-Item -ItemType Directory -Path $dir | Out-Null
  try {
    for ($i = 0; $i -lt $count; $i++) {
      [void](Shot (Join-Path $dir ("frame-{0:000}.png" -f $i)) $handle)
      if ($i -lt ($count - 1)) { Start-Sleep -Milliseconds $intervalMs }
    }
    $ffmpeg = Get-Command ffmpeg -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $ffmpeg) { throw 'ffmpeg not found' }
    $fps = [Math]::Max(1, [int](1000 / [Math]::Max(1, $intervalMs)))
    $encoded = Join-Path $dir "clip.$format"
    $encoderArgs = @('-nostdin', '-loglevel', 'error', '-framerate', "$fps", '-i', (Join-Path $dir 'frame-%03d.png'))
    if ($format -eq 'gif') {
      $encoderArgs += @('-filter_complex_threads', '1', '-filter_complex', 'scale=960:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse', '-f', 'gif', $encoded)
    } else {
      $encoderArgs += @('-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', '-pix_fmt', 'yuv420p', '-vcodec', 'libx264', '-preset', 'veryfast', '-f', 'mp4', $encoded)
    }
    & $ffmpeg.Source @encoderArgs | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "ffmpeg failed (exit $LASTEXITCODE)" }
    $clip = Get-Item -LiteralPath $encoded -ErrorAction SilentlyContinue
    if (-not $clip -or $clip.Length -le 0) { throw 'ffmpeg produced no clip' }
    Move-Item -LiteralPath $encoded -Destination $target -Force
    if ($format -eq 'mp4') {
      try {
        Copy-Item -LiteralPath (Join-Path $dir 'frame-000.png') -Destination ([IO.Path]::ChangeExtension($target, '.png')) -Force
      } catch {}
    }
    "video: $target ($([math]::Round($clip.Length / 1KB, 1)) KB, $count frames @ $fps fps, $format)"
  } catch {
    throw "VIDEO_FAILED: $($_.Exception.Message); frames kept in $dir"
  }
  Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
}

function New-ShotGraphics($bitmap) {
  return [System.Drawing.Graphics]::FromImage($bitmap)
}

function Capture-ShotBitmap([System.IntPtr]$h, [string]$method) {
  $window = $h -ne [System.IntPtr]::Zero
  if ($window) {
    $r = New-Object Cua.Native+RECT
    if (-not [Cua.Native]::GetWindowRect($h, [ref]$r)) { throw 'CAPTURE_FAILED: could not read window bounds.' }
    $left = $r.Left; $top = $r.Top
    $w = $r.Right - $r.Left; $hh = $r.Bottom - $r.Top
  } else {
    $v = [System.Windows.Forms.SystemInformation]::VirtualScreen
    $left = $v.Left; $top = $v.Top; $w = $v.Width; $hh = $v.Height
  }
  if ($w -le 0 -or $hh -le 0) { throw 'CAPTURE_FAILED: capture area has no size.' }
  $bmp = New-Object System.Drawing.Bitmap $w, $hh
  try {
    $g = New-ShotGraphics $bmp
    try {
      if ($window -and $method -eq 'print') {
        # PW_RENDERFULLCONTENT for Chromium/Electron. Do not silently switch to
        # visible pixels (they could belong to a different, overlapping app).
        $hdc = $g.GetHdc()
        try {
          if (-not [Cua.Native]::PrintWindow($h, $hdc, 2)) {
            throw 'CAPTURE_FAILED: PrintWindow failed. Use method=screen if the window is visible.'
          }
        } finally { $g.ReleaseHdc($hdc) }
      } else {
        $g.CopyFromScreen($left, $top, 0, 0, $bmp.Size)
      }
    } finally { $g.Dispose() }
    return $bmp
  } catch {
    $bmp.Dispose()
    throw
  }
}

function Shot([string]$target, [System.IntPtr]$h) {
  if (-not $target) {
    $dir = Join-Path $env:TEMP 'dsh-cua'
    $target = New-CapturePath $dir 'shot' '.png'
  }
  $dir = Split-Path -Parent $target; if ($dir) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
  $bmp = Capture-ShotBitmap $h $Method
  try {
    $bmp.Save($target, [System.Drawing.Imaging.ImageFormat]::Png)
    Write-Output $target
  } finally { $bmp.Dispose() }
}

function Wait-For([string]$text, [string]$windowName, [int]$timeout) {
  if (-not $windowName) { throw '-Window is required' }
  $problem = ''
  $deadline = (Get-Date).AddMilliseconds($timeout)
  while ((Get-Date) -lt $deadline) {
    # The window may appear, or be replaced by another one, while we wait.
    $probe = [System.IntPtr]::Zero
    try { $probe = Get-WindowHandle $windowName } catch {}
    if ($probe -ne [System.IntPtr]::Zero) {
      if (-not $text) { return "window-ready:$probe" }
      # The window may close while its tree is read; then we go on waiting.
      try {
        $name = Find-UiText $probe $text
        $problem = ''
        if ($name) { return "element-ready:$name" }
      } catch { $problem = "; the window could not be read: $($_.Exception.Message)" }
    }
    Start-Sleep -Milliseconds 120
  }
  return "timeout$problem"
}

function Invoke-WindowOp([System.IntPtr]$h) {
  switch ($Op) {
    'max' { [void][Cua.Native]::ShowWindow($h, 3) }
    'min' { [void][Cua.Native]::ShowWindow($h, 6) }
    'normal' {
      # ShowWindow(SW_RESTORE) does NOT clear WS_EX_TOPMOST: a topmost experiment
      # would leave the window above everything forever. Drop it explicitly.
      [void][Cua.Native]::SetWindowPos($h, [System.IntPtr](-2), 0, 0, 0, 0, 0x0001 -bor 0x0002)
      [void][Cua.Native]::ShowWindow($h, 9)
    }
    'untopmost' { [void][Cua.Native]::SetWindowPos($h, [System.IntPtr](-2), 0, 0, 0, 0, 0x0001 -bor 0x0002) }
    'topmost' { [void][Cua.Native]::SetWindowPos($h, [System.IntPtr](-1), 0, 0, 0, 0, 0x0001 -bor 0x0002) }
    'move' { [void][Cua.Native]::SetWindowPos($h, [System.IntPtr]::Zero, $X, $Y, 0, 0, 0x0001) }
    'park' {
      # Move the window far off any monitor: it keeps rendering and stays
      # scriptable (PrintWindow), but never covers the user's work.
      $r = New-Object Cua.Native+RECT
      [void][Cua.Native]::GetWindowRect($h, [ref]$r)
      $script:parkedX = $r.Left; $script:parkedY = $r.Top
      [void][Cua.Native]::SetWindowPos($h, [System.IntPtr]::Zero, -6000, -6000, 0, 0, 0x0001 -bor 0x0010)
      return "parked at -6000,-6000 (was $($r.Left),$($r.Top))"
    }
    'unpark' {
      $x = if ($script:parkedX -ne $null) { $script:parkedX } else { 100 }
      $y = if ($script:parkedY -ne $null) { $script:parkedY } else { 100 }
      [void][Cua.Native]::SetWindowPos($h, [System.IntPtr]::Zero, $x, $y, 0, 0, 0x0001)
      return "restored to $x,$y"
    }
    'resize' {
      if ($Width -gt 0 -and $Height -gt 0) { [void][Cua.Native]::SetWindowPos($h, [System.IntPtr]::Zero, 0, 0, $Width, $Height, 0x0002) }
      else { throw '-resize needs -W and -H' }
    }
  }
  return "window op: $Op"
}

function Shot-Region([string]$target, [System.IntPtr]$h, [int]$rx, [int]$ry, [int]$rw, [int]$rh) {
  if ($rw -le 0 -or $rh -le 0) { throw 'region needs positive width and height' }
  $dir = Split-Path -Parent $target; if ($dir) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
  # Crop the same backend as a full screenshot.
  $full = Capture-ShotBitmap $h $Method
  try {
    $x = [Math]::Max(0, [Math]::Min($rx, $full.Width - 1))
    $y = [Math]::Max(0, [Math]::Min($ry, $full.Height - 1))
    $cw = [Math]::Min($rw, $full.Width - $x)
    $ch = [Math]::Min($rh, $full.Height - $y)
    $rect = New-Object System.Drawing.Rectangle $x, $y, $cw, $ch
    $crop = $full.Clone($rect, $full.PixelFormat)
    try { $crop.Save($target, [System.Drawing.Imaging.ImageFormat]::Png) }
    finally { $crop.Dispose() }
    Write-Output $target
  } finally { $full.Dispose() }
}

function Convert-Ocr([string]$imagePath) {
  # WinRT file APIs need a normalised absolute Windows path; callers may pass
  # forward slashes (Node's TEMP joins use them).
  $imagePath = (Resolve-Path -LiteralPath $imagePath).Path
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
  $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime]
  $null = [Windows.Storage.StorageFile, Windows.Foundation, ContentType = WindowsRuntime]
  $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  })[0]
  function Await($operation, $resultType) {
    $task = $asTask.MakeGenericMethod($resultType).Invoke($null, @($operation))
    $task.Wait(-1) | Out-Null
    $task.Result
  }
  $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($imagePath)) ([Windows.Storage.StorageFile])
  $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
  if (-not $engine) { throw 'no OCR language pack available' }
  $result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
  return $result.Text
}

function Get-TopWindows {
  $rows = New-Object System.Collections.ArrayList
  $cb = [Cua.Native+EnumProc]{
    param($hwnd, $param)
    if (-not [Cua.Native]::IsWindowVisible($hwnd)) { return $true }
    $len = [Cua.Native]::GetWindowTextLength($hwnd)
    $sb = New-Object System.Text.StringBuilder ([Math]::Max(8, $len + 1))
    [void][Cua.Native]::GetWindowText($hwnd, $sb, $sb.Capacity)
    $title = $sb.ToString()
    if ($title) {
      $cls = New-Object System.Text.StringBuilder 128
      [void][Cua.Native]::GetClassName($hwnd, $cls, $cls.Capacity)
      $procId = 0
      [void][Cua.Native]::GetWindowThreadProcessId($hwnd, [ref]$procId)
      $proc = (Get-Process -Id $procId -ErrorAction SilentlyContinue).ProcessName
      $r = New-Object Cua.Native+RECT
      [void][Cua.Native]::GetWindowRect($hwnd, [ref]$r)
      [void]$rows.Add([pscustomobject]@{
        hwnd = [int64]$hwnd; pid = $procId; proc = $proc; cls = $cls.ToString()
        title = $title; left = $r.Left; top = $r.Top
        w = $r.Right - $r.Left; h = $r.Bottom - $r.Top
      })
    }
    return $true
  }
  [void][Cua.Native]::EnumWindows($cb, [System.IntPtr]::Zero)
  return $rows
}

# The name of the first visible element with this text, or nothing. The whole tree comes in one call
# with the names in it: asking for each element on its own takes many seconds in a large window.
function Find-UiText([System.IntPtr]$hwnd, [string]$text) {
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes -ErrorAction Stop
  $element = [System.Windows.Automation.AutomationElement]
  $request = New-Object System.Windows.Automation.CacheRequest
  $request.Add($element::NameProperty)
  $request.AutomationElementMode = [System.Windows.Automation.AutomationElementMode]::None
  # The title bar repeats the title of the window, which says nothing about its content.
  $condition = New-Object System.Windows.Automation.AndCondition(
    (New-Object System.Windows.Automation.PropertyCondition($element::IsOffscreenProperty, $false)),
    (New-Object System.Windows.Automation.NotCondition((New-Object System.Windows.Automation.PropertyCondition($element::ControlTypeProperty, [System.Windows.Automation.ControlType]::TitleBar)))))
  # Taken before the request: with it the window itself would come without a handle to search from.
  $root = $element::FromHandle($hwnd)
  $scope = $request.Activate()
  try { $found = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition) }
  finally { $scope.Dispose() }
  foreach ($item in $found) {
    $name = $item.Cached.Name -replace '\s+', ' '
    if ($name.IndexOf($text, [StringComparison]::OrdinalIgnoreCase) -ge 0) { return $name }
  }
}

# Resolve the window lazily: actions such as wait poll for a window that does not
# exist yet, so a missing title must not abort the script up front.
$h = [System.IntPtr]::Zero
if ($Window) {
  try { $h = Get-WindowHandle $Window } catch { $h = [System.IntPtr]::Zero }
} elseif ($ProcessId -gt 0) {
  # Target a process directly: window titles clash and change, pids do not.
  $match = Get-TopWindows | Where-Object { $_.pid -eq $ProcessId } | Select-Object -First 1
  if ($match) { $h = [System.IntPtr]$match.hwnd }
}
# An explicit target that did not resolve must FAIL, never become a picture of
# the whole desktop: it could show what the user did not ask to share.
$explicitTarget = [bool]$Window -or ($ProcessId -gt 0)
function Assert-Target([System.IntPtr]$handle) {
  if ($explicitTarget -and $handle -eq [System.IntPtr]::Zero) {
    throw "window not found: '$Window' (pid $ProcessId); refusing to fall back to the whole screen"
  }
}
# 'wait' keeps its lazy resolution (it polls for a window that may appear later).
if ($explicitTarget -and $h -eq [System.IntPtr]::Zero -and $Action -notin @('wait')) {
  Assert-Target $h
}

switch ($Action) {
  'windows' {
    Get-TopWindows | Sort-Object proc, title | Format-Table -AutoSize hwnd, pid, proc, w, h, title | Out-String -Width 200
  }
  'shot' {
    if ($Width -gt 0 -and $Height -gt 0) {
      $target = if ($Path) { $Path } else { New-CapturePath (Join-Path $env:TEMP 'dsh-cua') 'region' '.png' }
      Shot-Region $target $h $X $Y $Width $Height
    } else {
      Shot $Path $h
    }
  }
  'clipboard' {
    if ($Text) { Set-Clipboard -Value $Text; "clipboard set ($($Text.Length) chars)" }
    else { $clip = Get-Clipboard -Raw; if ($null -eq $clip) { '' } else { $clip } }
  }
  'wait' {
    Wait-For $Text $Window $Timeout
  }
  'window' {
    if ($h -eq [System.IntPtr]::Zero) { throw '-Window or -ProcessId is required' }
    Invoke-WindowOp $h
  }
  'launch' {
    if (-not $Path) { throw '-Path is required' }
    # Silent launch: Chromium honours --window-position, so its window is born
    # off every monitor and never covers the user's work. Other apps are moved
    # off-screen as soon as their first window appears.
    $exeName = [System.IO.Path]::GetFileName($Path).ToLowerInvariant()
    $isChromium = $exeName -match '^(chrome|msedge|brave|vivaldi|chromium|yandex)\.exe$'
    if ($Park -and $isChromium -and ($LaunchArgs -notmatch 'window-position')) {
      $LaunchArgs = ((@($LaunchArgs, '--window-position=-6000,-6000') | Where-Object { $_ }) -join ' ').Trim()
    }
    $proc = if ($LaunchArgs) { Start-Process -FilePath $Path -ArgumentList $LaunchArgs -PassThru }
            else { Start-Process -FilePath $Path -PassThru }
    $deadline = (Get-Date).AddMilliseconds($Timeout)
    while ((Get-Date) -lt $deadline) {
      $win = Get-TopWindows | Where-Object { $_.pid -eq $proc.Id } | Select-Object -First 1
      if ($win) {
        if ($Park) {
          [void][Cua.Native]::SetWindowPos([System.IntPtr]$win.hwnd, [System.IntPtr]::Zero, -6000, -6000, 0, 0, 0x0001 -bor 0x0010)
          "launched pid=$($proc.Id) hwnd=$($win.hwnd) parked off-screen title=$($win.title)"
        } else {
          "launched pid=$($proc.Id) hwnd=$($win.hwnd) title=$($win.title)"
        }
        break
      }
      Start-Sleep -Milliseconds 200
    }
    if ((Get-Date) -ge $deadline) { "launched pid=$($proc.Id), no window within $Timeout ms" }
  }
  'record' {
    if ($h -eq [System.IntPtr]::Zero) { throw '-Window or -ProcessId is required' }
    $dir = if ($Path) { $Path } else { New-CapturePath $env:TEMP 'dsh-cua-record' }
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    $count = 0
    for ($i = 0; $i -lt $Frames; $i++) {
      $frame = Join-Path $dir ("frame-{0:000}.png" -f $i)
      [void](Shot $frame $h)
      $count += 1
      if ($i -lt ($Frames - 1)) { Start-Sleep -Milliseconds $Interval }
    }
    "recorded $count frames in $dir"
  }
  'video' { Save-Video $Path $h $Format $Frames $Interval }
  'ocr' {
    if (-not $Path) { throw '-Path is required' }
    Convert-Ocr $Path
  }
}
