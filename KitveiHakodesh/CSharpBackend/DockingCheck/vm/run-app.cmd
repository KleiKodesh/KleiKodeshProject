@echo off
rem Runs at the sign-in after install.bat's restart: the published app itself (docking-vm-check.yml, check = app).
if exist C:\OEM\ran exit
echo 1 > C:\OEM\ran
ping -n 60 127.0.0.1 > nul
powershell -NoProfile -ExecutionPolicy Bypass -File C:\OEM\run-app.ps1 after > C:\OEM\out\log-app-run.txt 2>&1
:finish
for /l %%i in (1,1,20) do (
  xcopy /y /q /i C:\OEM\out \\host.lan\Data > nul 2>&1
  echo done > \\host.lan\Data\done.txt
  if exist \\host.lan\Data\done.txt exit
  ping -n 10 127.0.0.1 > nul
)
exit
