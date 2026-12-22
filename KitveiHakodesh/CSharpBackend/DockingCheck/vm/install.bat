@echo off
rem Runs once, elevated, at the end of the unattended Windows setup (docking-vm-check.yml).
if not exist C:\OEM\out mkdir C:\OEM\out
ver > C:\OEM\out\windows.txt
rem Windows 10 22H2 has .NET Framework 4.8 built in: its version, for the log.
reg query "HKLM\SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full" /v Release >> C:\OEM\out\install.txt 2>&1
rem Nothing may cover the desktop: no elevation prompts, screen saver or sleep.
reg add "HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System" /v EnableLUA /t REG_DWORD /d 0 /f
reg add "HKCU\Control Panel\Desktop" /v ScreenSaveActive /d 0 /f
powercfg -x -monitor-timeout-ac 0
powercfg -x -standby-timeout-ac 0
reg add "HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Run" /v DockingCheck /d "cmd /c C:\OEM\run.cmd" /f
xcopy /y /q /i C:\OEM\out \\host.lan\Data > nul 2>&1
shutdown /r /t 20
