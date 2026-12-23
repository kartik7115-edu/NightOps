# Sends CTRL_C_EVENT to the console that process -TargetPid is attached to (graceful interrupt, like pressing Ctrl+C).
# Used only by the M0-D5 harness. The helper detaches from its own console, attaches to the target's, ignores the event itself.
# -Break sends CTRL_BREAK_EVENT instead: a process started under CREATE_NEW_PROCESS_GROUP (e.g. a detached Node parent) and its
# descendants ignore CTRL_C by inheritance, but CTRL_BREAK cannot be ignored that way.
param([Parameter(Mandatory)][int]$TargetPid, [switch]$Break)
$sig = @'
using System; using System.Runtime.InteropServices;
public static class CtrlC {
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool FreeConsole();
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool AttachConsole(uint pid);
  public delegate bool Handler(uint t);
  static readonly Handler Ignore = t => true; // swallow CTRL_C and CTRL_BREAK in this helper (the null handler masks CTRL_C only)
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool SetConsoleCtrlHandler(Handler h, bool add);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool GenerateConsoleCtrlEvent(uint ev, uint group);
  public static string Send(uint pid, uint ev) {
    FreeConsole();
    if (!AttachConsole(pid)) return "attach-failed:" + Marshal.GetLastWin32Error();
    SetConsoleCtrlHandler(Ignore, true);
    bool ok = GenerateConsoleCtrlEvent(ev, 0);
    int err = Marshal.GetLastWin32Error();
    System.Threading.Thread.Sleep(500);
    FreeConsole();
    return ok ? ("sent:" + (ev == 1 ? "CTRL_BREAK" : "CTRL_C")) : "send-failed:" + err;
  }
}
'@
Add-Type -TypeDefinition $sig
[CtrlC]::Send([uint32]$TargetPid, [uint32]($(if ($Break) { 1 } else { 0 })))
