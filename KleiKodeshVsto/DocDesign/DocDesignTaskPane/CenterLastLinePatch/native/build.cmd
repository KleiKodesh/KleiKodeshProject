@echo off
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul || exit /b 1
cd /d "%~dp0"
cl /nologo /O2 /W4 /LD /GS- centerlast.c /link /out:centerlast.dll kernel32.lib || exit /b 1
echo BUILD OK
