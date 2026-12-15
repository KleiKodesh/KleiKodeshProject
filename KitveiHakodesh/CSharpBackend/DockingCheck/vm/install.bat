@echo off
rem Runs once, elevated, at the end of the unattended Windows setup (docking-vm-check.yml).
mkdir C:\OEM\out
ver > C:\OEM\out\windows.txt
rem check = app: the published setup, before .NET 4.8 is here.
if exist C:\OEM\run-app.ps1 powershell -NoProfile -ExecutionPolicy Bypass -File C:\OEM\run-app.ps1 before > C:\OEM\out\log-app-before.txt 2>&1
rem An old image does not know the authority that signed .NET 4.8's setup.
certutil -addstore -f Root C:\OEM\root2011.cer > C:\OEM\out\install.txt 2>&1
C:\OEM\ndp48.exe /q /norestart /log C:\OEM\out\ndp48.htm
echo .NET 4.8 setup: %errorlevel% >> C:\OEM\out\install.txt
reg query "HKLM\SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full" /v Release >> C:\OEM\out\install.txt 2>&1
rem Nothing may cover the desktop: no elevation prompts, screen saver or sleep.
reg add "HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System" /v EnableLUA /t REG_DWORD /d 0 /f
reg add "HKCU\Control Panel\Desktop" /v ScreenSaveActive /d 0 /f
powercfg -x -monitor-timeout-ac 0
powercfg -x -standby-timeout-ac 0
reg add "HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Run" /v DockingCheck /d "cmd /c C:\OEM\run.cmd" /f
xcopy /y /q /i C:\OEM\out \\host.lan\Data > nul 2>&1
shutdown /r /t 20
