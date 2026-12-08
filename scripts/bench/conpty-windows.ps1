param(
    [Parameter(Mandatory=$true)][string]$CommandLine,
    [Parameter(Mandatory=$true)][string]$WorkingDirectory,
    [int]$Columns = 160,
    [int]$Rows = 48
)
# Runs a terminal app in a Windows pseudo console (ConPTY) for benchmarks: the app's screen output is copied
# to stdout as raw bytes, stdin bytes are typed into it, and "PID <n>" goes to stderr once it has started.
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using Microsoft.Win32.SafeHandles;

public static class PseudoConsole {
    [StructLayout(LayoutKind.Sequential)] struct Coord { public short X, Y; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct StartupInfo {
        public int cb; public string lpReserved, lpDesktop, lpTitle; public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError; }
    [StructLayout(LayoutKind.Sequential)] struct StartupInfoEx { public StartupInfo StartupInfo; public IntPtr lpAttributeList; }
    [StructLayout(LayoutKind.Sequential)] struct ProcessInformation { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }

    [DllImport("kernel32.dll", SetLastError = true)] static extern bool CreatePipe(out SafeFileHandle read, out SafeFileHandle write, IntPtr attributes, int size);
    [DllImport("kernel32.dll", SetLastError = true)] static extern int CreatePseudoConsole(Coord size, SafeFileHandle input, SafeFileHandle output, uint flags, out IntPtr console);
    [DllImport("kernel32.dll", SetLastError = true)] static extern void ClosePseudoConsole(IntPtr console);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value, IntPtr size, IntPtr previous, IntPtr returnSize);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool CreateProcess(string application, string commandLine, IntPtr processAttributes, IntPtr threadAttributes, bool inheritHandles, uint flags, IntPtr environment, string directory, ref StartupInfoEx startup, out ProcessInformation info);
    [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);

    public static int Run(string commandLine, string directory, short columns, short rows) {
        SafeFileHandle inRead, inWrite, outRead, outWrite;
        if (!CreatePipe(out inRead, out inWrite, IntPtr.Zero, 0) || !CreatePipe(out outRead, out outWrite, IntPtr.Zero, 0)) throw new IOException("CreatePipe failed");
        IntPtr console;
        int hr = CreatePseudoConsole(new Coord { X = columns, Y = rows }, inRead, outWrite, 0, out console);
        if (hr != 0) throw new IOException("CreatePseudoConsole failed: " + hr);
        inRead.Dispose(); outWrite.Dispose();

        IntPtr size = IntPtr.Zero;
        InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
        var startup = new StartupInfoEx();
        startup.StartupInfo.cb = Marshal.SizeOf(typeof(StartupInfoEx));
        // STARTF_USESTDHANDLES with null handles: otherwise the app inherits this helper's redirected pipes
        // instead of the pseudo console, and terminal apps refuse to run.
        startup.StartupInfo.dwFlags = 0x00000100;
        startup.lpAttributeList = Marshal.AllocHGlobal(size);
        if (!InitializeProcThreadAttributeList(startup.lpAttributeList, 1, 0, ref size)) throw new IOException("InitializeProcThreadAttributeList failed");
        // PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE
        if (!UpdateProcThreadAttribute(startup.lpAttributeList, 0, (IntPtr)0x00020016, console, (IntPtr)IntPtr.Size, IntPtr.Zero, IntPtr.Zero)) throw new IOException("UpdateProcThreadAttribute failed");
        ProcessInformation info;
        // EXTENDED_STARTUPINFO_PRESENT
        if (!CreateProcess(null, commandLine, IntPtr.Zero, IntPtr.Zero, false, 0x00080000, IntPtr.Zero, directory, ref startup, out info))
            throw new IOException("CreateProcess failed: " + Marshal.GetLastWin32Error());
        var stderr = Console.Error; stderr.WriteLine("PID " + info.dwProcessId); stderr.Flush();

        var output = new FileStream(outRead, FileAccess.Read);
        var input = new FileStream(inWrite, FileAccess.Write);
        var stdout = Console.OpenStandardOutput();
        var stdin = Console.OpenStandardInput();
        var pump = new Thread(() => { var buffer = new byte[65536]; int n; try { while ((n = output.Read(buffer, 0, buffer.Length)) > 0) { stdout.Write(buffer, 0, n); stdout.Flush(); } } catch (IOException) { } });
        pump.IsBackground = true; pump.Start();
        var keys = new Thread(() => { var buffer = new byte[4096]; int n; try { while ((n = stdin.Read(buffer, 0, buffer.Length)) > 0) { input.Write(buffer, 0, n); input.Flush(); } } catch (IOException) { } });
        keys.IsBackground = true; keys.Start();
        WaitForSingleObject(info.hProcess, 0xFFFFFFFF);
        ClosePseudoConsole(console);
        pump.Join(2000);
        return 0;
    }
}
'@
exit [PseudoConsole]::Run($CommandLine, $WorkingDirectory, [int16]$Columns, [int16]$Rows)
