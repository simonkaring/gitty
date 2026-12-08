param([Parameter(Mandatory=$true)][int]$ProcessId)
# Benchmarks a natively drawn app window: renders it with PrintWindow (works while covered), reads it with
# Windows OCR, clicks through posted mouse messages, and types with real keyboard input after focusing the window
# (natively drawn apps ignore posted characters). One JSON command per stdin line, one base64-encoded JSON reply
# per stdout line: {"op":"text"} -> {"lines":[{"text","x","y","w","h"}]}, {"op":"click","x","y"},
# {"op":"type","text"}, {"op":"key","vk"}. Coordinates are window-relative pixels.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing, System.Runtime.WindowsRuntime, System.Windows.Forms
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System; using System.Drawing; using System.Runtime.InteropServices;
public static class Win {
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int L, T, R, B; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out Rect r);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref Point p);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint f);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [StructLayout(LayoutKind.Sequential)] struct KeyInput { public uint type; public ushort vk, scan; public uint flags, time; public IntPtr extra; public uint pad1, pad2; }
  [DllImport("user32.dll")] static extern uint SendInput(uint count, KeyInput[] inputs, int size);
  // Real keyboard input needs the window in front; a bare Alt press lets a background process take focus.
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, IntPtr pid);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint from, uint to, bool attach);
  [DllImport("user32.dll")] static extern void SwitchToThisWindow(IntPtr h, bool altTab);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  public static bool Focus(IntPtr h) {
    for (int i = 0; i < 3 && GetForegroundWindow() != h; i++) {
      keybd_event(0x12, 0, 0, UIntPtr.Zero); keybd_event(0x12, 0, 2, UIntPtr.Zero);
      // Sharing input state with the current foreground thread lifts the foreground lock for this call.
      uint self = GetCurrentThreadId(), front = GetWindowThreadProcessId(GetForegroundWindow(), IntPtr.Zero);
      bool attached = front != self && AttachThreadInput(self, front, true);
      BringWindowToTop(h); SetForegroundWindow(h);
      if (attached) AttachThreadInput(self, front, false);
      if (GetForegroundWindow() != h) SwitchToThisWindow(h, true);
      System.Threading.Thread.Sleep(150);
    }
    return GetForegroundWindow() == h;
  }
  public static void Key(ushort vk, ushort scan, uint flags) {
    var down = new KeyInput { type = 1, vk = vk, scan = scan, flags = flags };
    var up = new KeyInput { type = 1, vk = vk, scan = scan, flags = flags | 2 };
    SendInput(2, new[] { down, up }, Marshal.SizeOf(typeof(KeyInput)));
  }
  public static void Text(string text) { foreach (char c in text) { Key(0, c, 4 /* KEYEVENTF_UNICODE */); System.Threading.Thread.Sleep(10); } }
  [DllImport("user32.dll")] static extern short VkKeyScan(char c);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint type);
  // Posts the key-down, character and key-up a real keypress produces; works without focus or a visible desktop.
  public static void PostKey(IntPtr h, ushort vk, char c) {
    uint scan = MapVirtualKey(vk, 0);
    var down = (IntPtr)(1 | (scan << 16)); var up = (IntPtr)unchecked((int)(1 | (scan << 16) | 0xC0000000));
    PostMessage(h, 0x100, (IntPtr)vk, down);
    if (c != '\0') PostMessage(h, 0x102, (IntPtr)c, down);
    PostMessage(h, 0x101, (IntPtr)vk, up);
    System.Threading.Thread.Sleep(15);
  }
  public static void PostText(IntPtr h, string text) { foreach (char c in text) PostKey(h, (ushort)(VkKeyScan(c) & 0xFF), c); }
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, int dx, int dy, uint data, UIntPtr extra);
  // A real click at a window-relative point; needs a displayed desktop and the window in front.
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hgt, uint flags);
  // Real input lands on whatever is under the pointer, so only click where this window is visibly on top.
  public static bool RealClick(IntPtr h, int x, int y) {
    Rect r; GetWindowRect(h, out r);
    if (GetAncestor(WindowFromPoint(new Point(r.L + x, r.T + y)), 2) != h) return false;
    SetCursorPos(r.L + x, r.T + y); System.Threading.Thread.Sleep(50);
    mouse_event(2, 0, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(40); mouse_event(4, 0, 0, 0, UIntPtr.Zero);
    return true;
  }
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
  // On a displayed desktop with the window on top, copy the screen: PrintWindow can return a stale frame for
  // GPU-presented (flip-model) windows. Otherwise PrintWindow, which works while covered or undisplayed.
  public static Bitmap Capture(IntPtr h) {
    Rect r; GetWindowRect(h, out r);
    var image = new Bitmap(r.R - r.L, r.B - r.T);
    var center = new Point((r.L + r.R) / 2, (r.T + r.B) / 2);
    bool onTop = GetAncestor(WindowFromPoint(center), 2) == h;
    using (var g = Graphics.FromImage(image)) {
      bool copied = false;
      if (onTop) { try { g.CopyFromScreen(r.L, r.T, 0, 0, image.Size); copied = true; } catch (System.ComponentModel.Win32Exception) { } }
      if (!copied) { var dc = g.GetHdc(); PrintWindow(h, dc, 2); g.ReleaseHdc(dc); }
    }
    return image;
  }
  // Window-relative pixel -> client coordinates packed for mouse messages.
  public static IntPtr ClientPoint(IntPtr h, int x, int y) {
    Rect r; GetWindowRect(h, out r); var origin = new Point(0, 0); ClientToScreen(h, ref origin);
    int cx = x - (origin.X - r.L), cy = y - (origin.Y - r.T);
    return (IntPtr)((cy << 16) | (cx & 0xFFFF));
  }
}
'@
[void][Win]::SetProcessDPIAware()
[void][Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
[void][Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType=WindowsRuntime]
[void][Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
function Await($operation, [type]$type) { $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation)); [void]$task.Wait(-1); $task.Result }
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
$scale = 2  # small UI text reads far more reliably when enlarged
$file = Join-Path ([IO.Path]::GetTempPath()) "window-ocr-$ProcessId.png"

function Window { $h = (Get-Process -Id $ProcessId).MainWindowHandle; if ($h -eq 0) { throw 'no window' }; $h }
function Read-Text {
  $h = Window
  $image = [Win]::Capture($h)
  $big = New-Object System.Drawing.Bitmap ($image.Width * $scale), ($image.Height * $scale)
  $g = [System.Drawing.Graphics]::FromImage($big); $g.InterpolationMode = 'HighQualityBicubic'; $g.DrawImage($image, 0, 0, $big.Width, $big.Height); $g.Dispose(); $image.Dispose()
  $big.Save($file, [System.Drawing.Imaging.ImageFormat]::Png); $big.Dispose()
  $storage = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($file)) ([Windows.Storage.StorageFile])
  $stream = Await ($storage.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
  $result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
  $stream.Dispose(); $bitmap.Dispose()
  @($result.Lines | ForEach-Object {
    $words = @($_.Words); $first = $words[0].BoundingRect; $last = $words[-1].BoundingRect
    # OCR can return control characters, which would break the one-JSON-reply-per-line protocol.
    [pscustomobject]@{ text = ($_.Text -replace '[\x00-\x1f\x7f]', ' '); x = [int]($first.X / $scale); y = [int]($first.Y / $scale); w = [int](($last.X + $last.Width - $first.X) / $scale); h = [int]($first.Height / $scale) }
  })
}

$stdin = [Console]::In
while ($null -ne ($line = $stdin.ReadLine())) {
  try {
    $cmd = $line | ConvertFrom-Json
    switch ($cmd.op) {
      'text' { $reply = @{ lines = @(Read-Text) } }
      'save' { $image = [Win]::Capture((Window)); $image.Save($cmd.path); $image.Dispose(); $reply = @{ ok = $true } }
      'screen' {
        $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $image = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
        $g = [System.Drawing.Graphics]::FromImage($image); $g.CopyFromScreen(0, 0, 0, 0, $image.Size); $g.Dispose(); $image.Save($cmd.path); $image.Dispose(); $reply = @{ ok = $true }
      }
      # Maximized, so columns aren't too narrow to read (the app may remember a smaller size from another display).
      # Topmost too: no other process may take the foreground, but any may stack a window on top for real clicks.
      'maximize' { $h = Window; [void][Win]::ShowWindow($h, 3); [void][Win]::SetWindowPos($h, [IntPtr]-1, 0, 0, 0, 0, 0x0013); $reply = @{ ok = $true } }
      # A pointer move over the window: event-driven UIs (egui) only redraw on input, even after background work.
      'hover' { $h = Window; [void][Win]::PostMessage($h, 0x200, [IntPtr]0, [Win]::ClientPoint($h, $cmd.x, $cmd.y)); $reply = @{ ok = $true } }
      'click' {
        $h = Window
        # Real input when the desktop allows it (some widgets ignore posted clicks); otherwise posted messages.
        if ([Win]::RealClick($h, $cmd.x, $cmd.y)) { $reply = @{ ok = $true; real = $true }; break }
        $p = [Win]::ClientPoint($h, $cmd.x, $cmd.y)
        [void][Win]::PostMessage($h, 0x200, [IntPtr]0, $p); Start-Sleep -Milliseconds 30
        [void][Win]::PostMessage($h, 0x201, [IntPtr]1, $p); Start-Sleep -Milliseconds 60
        [void][Win]::PostMessage($h, 0x202, [IntPtr]0, $p); $reply = @{ ok = $true }
      }
      # Real input when the window can take focus; otherwise (locked or undisplayed desktop) posted keypresses.
      'type' { $h = Window; if ([Win]::Focus($h)) { [Win]::Text($cmd.text) } else { [Win]::PostText($h, $cmd.text) }; $reply = @{ ok = $true } }
      'key' { $h = Window; if ([Win]::Focus($h)) { [Win]::Key([uint16]$cmd.vk, 0, 0) } else { [Win]::PostKey($h, [uint16]$cmd.vk, $(if ($cmd.vk -eq 13) { [char]13 } else { [char]0 })) }; $reply = @{ ok = $true } }
      default { throw "unknown op $($cmd.op)" }
    }
  } catch { $reply = @{ error = $_.Exception.Message } }
  # Base64 per reply: OCR text can hold characters that would split or corrupt a raw JSON line.
  [Console]::Out.WriteLine([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($reply | ConvertTo-Json -Compress -Depth 4)))); [Console]::Out.Flush()
}
