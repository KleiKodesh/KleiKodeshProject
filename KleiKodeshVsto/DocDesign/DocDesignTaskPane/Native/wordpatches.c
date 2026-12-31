// WordPatches32.dll / WordPatches64.dll: all patches of Word in one file, one for 32-bit Word and one for 64-bit (a process loads only
// DLLs of its own kind). Loading it changes nothing in Word: each patch hooks when its own ...Configure is called the first time,
// so a feature that is off leaves Word as it is.
#include <windows.h>
BOOL WINAPI DllMain(HINSTANCE h, DWORD reason, LPVOID reserved) {
    (void)reserved;
    if (reason == DLL_PROCESS_ATTACH) DisableThreadLibraryCalls(h);
    return TRUE;
}
