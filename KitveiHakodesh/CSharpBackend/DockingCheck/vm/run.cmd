@echo off
rem Runs at the sign-in after install.bat's restart: every mode of the check. The results go to the host
rem after each one, so a hang shows how far it came.
if exist C:\OEM\ran exit
echo 1 > C:\OEM\ran
rem The desktop settles.
ping -n 60 127.0.0.1 > nul
set GITHUB_ACTIONS=true
cd /d C:\OEM\check
call :send
DockingCheck.exe selfcheck > C:\OEM\out\log-selfcheck.txt 2>&1
if errorlevel 1 goto finish
call :send
for %%m in (control ours mimic guide snapoff) do call :mode %%m
DockingCheck.exe compare > C:\OEM\out\table.txt 2>&1
call :mode probe
:finish
for /l %%i in (1,1,20) do (
  call :send
  echo done > \\host.lan\Data\done.txt
  if exist \\host.lan\Data\done.txt exit
  ping -n 10 127.0.0.1 > nul
)
exit

:mode
DockingCheck.exe %1 > C:\OEM\out\log-%1.txt 2>&1
:send
xcopy /y /q /i C:\OEM\out \\host.lan\Data > nul 2>&1
exit /b 0
