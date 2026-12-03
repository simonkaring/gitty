param([Parameter(Mandatory=$true)][int]$ProcessId)
# Gives a benchmarked app real Windows focus, as a user's click would. Windows refuses SetForegroundWindow
# from background processes unless a key event just happened, so a bare Alt press/release precedes it.
$ErrorActionPreference = 'Stop'
Add-Type @'
using System; using System.Runtime.InteropServices;
public static class Focus {
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd, int cmd);
}
'@
# The window can belong to any process in the app's tree (Electron and WebView2 apps use helpers).
$all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId
$tree = [Collections.Generic.List[int]]::new(); $tree.Add($ProcessId)
for ($i = 0; $i -lt $tree.Count; $i++) { foreach ($p in $all) { if ($p.ParentProcessId -eq $tree[$i] -and -not $tree.Contains([int]$p.ProcessId)) { $tree.Add([int]$p.ProcessId) } } }
$hwnd = Get-Process -Id $tree -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1 -ExpandProperty MainWindowHandle
if (-not $hwnd) { throw "No window in the process tree of $ProcessId." }
for ($attempt = 0; $attempt -lt 3; $attempt++) {
  [Focus]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
  [Focus]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
  [void][Focus]::ShowWindow($hwnd, 9)
  [void][Focus]::SetForegroundWindow($hwnd)
  Start-Sleep -Milliseconds 200
  if ([Focus]::GetForegroundWindow() -eq $hwnd) { return }
}
throw 'Windows kept another window in the foreground.'
