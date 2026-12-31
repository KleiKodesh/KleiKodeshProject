@echo off
rem WordPatches32.dll and WordPatches64.dll, here. vcvars is looked up with vswhere, so it also runs in GitHub Actions.
for /f "usebackq delims=" %%i in (`"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -property installationPath`) do set VS=%%i
cd /d "%~dp0"
call :one 32 "/Oy-" || exit /b 1
call :one 64 "" || exit /b 1
echo BUILD OK
exit /b 0

:one
setlocal
call "%VS%\VC\Auxiliary\Build\vcvars%1.bat" >nul || exit /b 1
if not exist obj%1 mkdir obj%1
cl /nologo /O2 %~2 /W4 /MT /LD /GS- /Foobj%1\ wordpatches.c ..\HebrewNumbering\native\hebnum.c ..\CenterLastLinePatch\native\centerlast.c ..\FootnoteLayout\native\ftnlay.c ..\HangingWindowPatch\native\hangwin.c ..\VerticalJustifyPatch\native\vjfix.c /link /out:WordPatches%1.dll /implib:obj%1\WordPatches.lib kernel32.lib user32.lib || exit /b 1
rd /s /q obj%1
exit /b 0
