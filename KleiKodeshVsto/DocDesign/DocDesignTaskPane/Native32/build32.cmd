@echo off
rem 32-bit builds of the patches, into Native32\x86. vcvars32 is looked up with vswhere, so it also runs in GitHub Actions.
for /f "usebackq delims=" %%i in (`"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -property installationPath`) do set VS=%%i
call "%VS%\VC\Auxiliary\Build\vcvars32.bat" >nul || exit /b 1
cd /d "%~dp0"
if not exist x86 mkdir x86
if not exist obj mkdir obj
cl /nologo /O2 /Oy- /W4 /MT /LD /GS- /Foobj\ ..\HebrewNumbering\native\hebnum.c /link /out:x86\hebnum.dll /implib:obj\hebnum.lib kernel32.lib || exit /b 1
cl /nologo /O2 /Oy- /W4 /MT /LD /GS- /Foobj\ ..\CenterLastLinePatch\native\centerlast.c /link /out:x86\centerlast.dll /implib:obj\centerlast.lib kernel32.lib || exit /b 1
cl /nologo /O2 /Oy- /W4 /MT /LD /GS- /Foobj\ ..\FootnoteLayout\native\ftnlay.c /link /out:x86\ftnlay.dll /implib:obj\ftnlay.lib kernel32.lib user32.lib || exit /b 1
cl /nologo /O2 /Oy- /W4 /MT /LD /GS- /Foobj\ ..\HangingWindowPatch\native\hangwin.c /link /out:x86\hangwin.dll /implib:obj\hangwin.lib kernel32.lib || exit /b 1
cl /nologo /O2 /Oy- /W4 /MT /LD /GS- /Foobj\ ..\VerticalJustifyPatch\native\vjfix.c /link /out:x86\vjfix.dll /implib:obj\vjfix.lib kernel32.lib || exit /b 1
echo BUILD32 OK
