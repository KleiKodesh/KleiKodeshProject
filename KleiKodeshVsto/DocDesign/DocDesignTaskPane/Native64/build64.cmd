@echo off
rem 64-bit builds of the patches, beside their sources. vcvars64 is looked up with vswhere, so it also runs in GitHub Actions.
for /f "usebackq delims=" %%i in (`"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -property installationPath`) do set VS=%%i
call "%VS%\VC\Auxiliary\Build\vcvars64.bat" >nul || exit /b 1
cd /d "%~dp0"
if not exist obj mkdir obj
cl /nologo /O2 /W4 /MT /LD /GS- /Foobj\ ..\HebrewNumbering\native\hebnum.c /link /out:..\HebrewNumbering\native\hebnum.dll /implib:obj\hebnum.lib kernel32.lib || exit /b 1
cl /nologo /O2 /W4 /MT /LD /GS- /Foobj\ ..\CenterLastLinePatch\native\centerlast.c /link /out:..\CenterLastLinePatch\native\centerlast.dll /implib:obj\centerlast.lib kernel32.lib || exit /b 1
cl /nologo /O2 /W4 /MT /LD /GS- /Foobj\ ..\FootnoteLayout\native\ftnlay.c /link /out:..\FootnoteLayout\native\ftnlay.dll /implib:obj\ftnlay.lib kernel32.lib user32.lib || exit /b 1
cl /nologo /O2 /W4 /MT /LD /GS- /Foobj\ ..\HangingWindowPatch\native\hangwin.c /link /out:..\HangingWindowPatch\native\hangwin.dll /implib:obj\hangwin.lib kernel32.lib || exit /b 1
cl /nologo /O2 /W4 /MT /LD /GS- /Foobj\ ..\VerticalJustifyPatch\native\vjfix.c /link /out:..\VerticalJustifyPatch\native\vjfix.dll /implib:obj\vjfix.lib kernel32.lib || exit /b 1
echo BUILD64 OK
