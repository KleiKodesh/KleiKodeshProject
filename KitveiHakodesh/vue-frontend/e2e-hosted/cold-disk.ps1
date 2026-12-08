# Speed rig: empties Windows' file cache, so the next read of seforim.db comes from the disk the way it does
# after a reboot. Needs an elevated shell (the CI runner is). Prints the two NTSTATUS codes (0 = done).
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class ColdDisk {
  [DllImport("ntdll.dll")] public static extern int RtlAdjustPrivilege(int privilege, bool enable, bool thread, out bool was);
  [DllImport("ntdll.dll")] public static extern int NtSetSystemInformation(int infoClass, ref int info, int length);
  [DllImport("kernel32.dll")] public static extern bool SetSystemFileCacheSize(IntPtr min, IntPtr max, int flags);
}
"@
$was = $false
[ColdDisk]::RtlAdjustPrivilege(5, $true, $false, [ref]$was) | Out-Null   # SeIncreaseQuotaPrivilege
[ColdDisk]::RtlAdjustPrivilege(13, $true, $false, [ref]$was) | Out-Null  # SeProfileSingleProcessPrivilege
[ColdDisk]::SetSystemFileCacheSize([IntPtr](-1), [IntPtr](-1), 0) | Out-Null  # the cache's working set out
$flush = 3; $a = [ColdDisk]::NtSetSystemInformation(80, [ref]$flush, 4)  # MemoryFlushModifiedList
$purge = 4; $b = [ColdDisk]::NtSetSystemInformation(80, [ref]$purge, 4)  # MemoryPurgeStandbyList
"cold disk: flush 0x{0:X8}, purge 0x{1:X8}" -f $a, $b
