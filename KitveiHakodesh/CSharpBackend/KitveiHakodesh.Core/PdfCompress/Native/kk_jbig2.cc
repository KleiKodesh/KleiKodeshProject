// kk_jbig2.dll: ONE export that encodes a 1-bit bitmap as a JBIG2 *generic region* (lossless).
// Never symbol mode, never a lossy option. Output is PDF-embedded form (no file header),
// ready to be a /JBIG2Decode stream with no /JBIG2Globals.
// Built by .github/workflows/pdf-compress-native.yml (jbig2enc + static Leptonica).
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <allheaders.h>
#include "jbig2enc.h"

// bits: rows MSB-first, `stride` bytes per row, bit 1 = black (JBIG2 sense).
// Returns the encoded length (>0) written to `out`; 0 when the result would not fit in
// `out_capacity` (i.e. it is not smaller than what the caller has); <0 on error:
// -1 bad arguments, -2 out of memory, -3 encoder failed, -4 C++ exception.
extern "C" __declspec(dllexport) int kk_jbig2_encode_generic(
    const uint8_t* bits, int width, int height, int stride, uint8_t* out, int out_capacity)
{
    if (!bits || !out || width <= 0 || height <= 0 || stride < (width + 7) / 8 || out_capacity <= 0)
        return -1;
    try {
        setMsgSeverity(L_SEVERITY_NONE);
        PIX* pix = pixCreate(width, height, 1);
        if (!pix) return -2;
        l_uint32* data = pixGetData(pix);
        const int wpl = pixGetWpl(pix);
        const int fullBytes = width / 8;
        const int rem = width % 8;
        const uint8_t lastMask = rem ? (uint8_t)(0xFF << (8 - rem)) : 0;
        for (int y = 0; y < height; ++y) {
            const uint8_t* src = bits + (size_t)y * stride;
            l_uint32* line = data + (size_t)y * wpl;
            for (int x = 0; x < fullBytes; ++x) SET_DATA_BYTE(line, x, src[x]);
            if (rem) SET_DATA_BYTE(line, fullBytes, src[fullBytes] & lastMask);
        }
        int length = 0;
        uint8_t* enc = jbig2_encode_generic(pix, false, 0, 0, true, &length);
        pixDestroy(&pix);
        if (!enc || length <= 0) { if (enc) free(enc); return -3; }
        int result = 0;
        if (length <= out_capacity) { memcpy(out, enc, (size_t)length); result = length; }
        free(enc);
        return result;
    } catch (...) {
        return -4;
    }
}
