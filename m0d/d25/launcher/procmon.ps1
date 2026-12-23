# Host process monitor for M0-D4/D5 evidence. Read-only: it only observes.
# Logs every process that appears while it runs (pid, parent pid, exe, command line) to a JSONL file,
# until the stop file exists. The command line is read natively (NtQueryInformationProcess class 60)
# inside the same 20 ms snapshot loop, so short-lived processes are captured too.
param([Parameter(Mandatory)] [string]$Out, [Parameter(Mandatory)] [string]$StopFile, [int]$IntervalMs = 20)
$ErrorActionPreference = "Stop"
Add-Type -TypeDefinition @"
using System; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class Snap {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public struct PE32 { public uint dwSize, cntUsage, th32ProcessID; public IntPtr th32DefaultHeapID; public uint th32ModuleID, cntThreads, th32ParentProcessID; public int pcPriClassBase; public uint dwFlags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst=260)] public string szExeFile; }
  [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr CreateToolhelp32Snapshot(uint f, uint p);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern bool Process32FirstW(IntPtr h, ref PE32 e);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern bool Process32NextW(IntPtr h, ref PE32 e);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr h, int cls, IntPtr buf, int len, out int ret);
  public static List<string> Take() {
    var l = new List<string>(); IntPtr h = CreateToolhelp32Snapshot(2, 0);
    var e = new PE32(); e.dwSize = (uint)Marshal.SizeOf(typeof(PE32));
    if (Process32FirstW(h, ref e)) { do { l.Add(e.th32ProcessID + "|" + e.th32ParentProcessID + "|" + e.szExeFile); } while (Process32NextW(h, ref e)); }
    CloseHandle(h); return l;
  }
  // PROCESS_QUERY_LIMITED_INFORMATION (0x1000) + ProcessCommandLineInformation (60): returns a UNICODE_STRING.
  public static string CmdLine(uint pid) {
    IntPtr h = OpenProcess(0x1000, false, pid); if (h == IntPtr.Zero) return null;
    try {
      int len = 0; NtQueryInformationProcess(h, 60, IntPtr.Zero, 0, out len); if (len <= 0) return null;
      IntPtr buf = Marshal.AllocHGlobal(len);
      try {
        if (NtQueryInformationProcess(h, 60, buf, len, out len) != 0) return null;
        ushort n = (ushort)Marshal.ReadInt16(buf); IntPtr s = Marshal.ReadIntPtr(buf, IntPtr.Size);
        return Marshal.PtrToStringUni(s, n / 2);
      } finally { Marshal.FreeHGlobal(buf); }
    } finally { CloseHandle(h); }
  }
}
"@
$seen = @{}
foreach ($row in [Snap]::Take()) { $seen[$row.Split('|')[0] + "|" + $row.Split('|')[2]] = $true }   # baseline: pre-existing processes
$w = New-Object IO.StreamWriter($Out, $true); $w.AutoFlush = $true
$w.WriteLine((@{ event = "monitor-start"; at = (Get-Date).ToString("o"); pid = $PID; baseline = $seen.Count } | ConvertTo-Json -Compress))
while (-not (Test-Path $StopFile)) {
  foreach ($row in [Snap]::Take()) {
    $p = $row.Split('|'); $k = $p[0] + "|" + $p[2]
    if (-not $seen.ContainsKey($k)) {
      $seen[$k] = $true
      $cmd = $null; try { $cmd = [Snap]::CmdLine([uint32]$p[0]) } catch {}
      $w.WriteLine((@{ event = "new"; at = (Get-Date).ToString("o"); pid = [int]$p[0]; ppid = [int]$p[1]; exe = $p[2]; cmd = $cmd } | ConvertTo-Json -Compress))
    }
  }
  Start-Sleep -Milliseconds $IntervalMs
}
$w.WriteLine((@{ event = "monitor-stop"; at = (Get-Date).ToString("o") } | ConvertTo-Json -Compress)); $w.Close()
