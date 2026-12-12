// Grainhouse OFX core: LUT transport format, half floats and LUT sampling. No OFX types, so tests can build it alone.
//
// LUT param format: "GHL1 <N> <base64>". The payload is zlib-compressed uint16 little endian values
// (value * 65535), N^3 RGB triplets with red varying fastest (same order as .cube). Each value is stored as
// the wrapping difference to the previous value of the same channel, which makes smooth LUTs compress well.
#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <sstream>
#include <string>
#include <vector>
#include <zlib.h>

namespace gh {

inline std::vector<uint8_t> b64decode(const std::string &s) {
    static int8_t T[256];
    static bool init = false;
    if (!init) {
        memset(T, -1, sizeof T);
        const char *A = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        for (int i = 0; i < 64; i++) T[(uint8_t)A[i]] = (int8_t)i;
        init = true;
    }
    std::vector<uint8_t> out;
    out.reserve(s.size() * 3 / 4);
    uint32_t acc = 0;
    int bits = 0;
    for (unsigned char c : s) {
        if (T[c] < 0) continue; // skips '=', whitespace
        acc = (acc << 6) | (uint32_t)T[c];
        bits += 6;
        if (bits >= 8) { bits -= 8; out.push_back((uint8_t)(acc >> bits)); }
    }
    return out;
}

// IEEE half from float, round to nearest even; overflow becomes inf, tiny values go through denormals.
inline uint16_t toHalf(float f) {
    uint32_t x; memcpy(&x, &f, 4);
    uint32_t sign = (x >> 16) & 0x8000, mant = x & 0x7fffff;
    if (((x >> 23) & 0xff) == 0xff) return (uint16_t)(sign | 0x7c00 | (mant ? 0x200 : 0)); // inf / nan
    int exp = (int)((x >> 23) & 0xff) - 127 + 15;
    if (exp >= 31) return (uint16_t)(sign | 0x7c00);
    if (exp <= 0) {
        if (exp < -10) return (uint16_t)sign;
        mant |= 0x800000;
        int shift = 14 - exp;
        uint32_t h = mant >> shift, rem = mant & ((1u << shift) - 1), half = 1u << (shift - 1);
        if (rem > half || (rem == half && (h & 1))) h++;
        return (uint16_t)(sign | h);
    }
    uint32_t h = sign | ((uint32_t)exp << 10) | (mant >> 13), rem = mant & 0x1fff;
    if (rem > 0x1000 || (rem == 0x1000 && (h & 1))) h++;
    return (uint16_t)h;
}

// Parses a "GHL1" LUT string into N^3*3 floats. Returns false on any malformed input.
inline bool decodeLut(const std::string &s, int &N, std::vector<float> &out) {
    std::istringstream in(s);
    std::string tag, b64;
    if (!(in >> tag >> N >> b64) || tag != "GHL1" || N < 2 || N > 129) return false;
    std::vector<uint8_t> z = b64decode(b64);
    size_t count = (size_t)N * N * N * 3;
    std::vector<uint8_t> raw(count * 2);
    uLongf len = (uLongf)raw.size();
    if (uncompress(raw.data(), &len, z.data(), (uLong)z.size()) != Z_OK || len != raw.size()) return false;
    out.resize(count);
    uint16_t prev[3] = {0, 0, 0};
    for (size_t i = 0; i < count; i++) {
        uint16_t d = (uint16_t)(raw[i * 2] | (raw[i * 2 + 1] << 8));
        uint16_t v = (uint16_t)(prev[i % 3] + d);
        prev[i % 3] = v;
        out[i] = v / 65535.f;
    }
    return true;
}

// Tetrahedral interpolation (the method Resolve uses for 3D LUTs). Input is clamped to 0..1, NaN to 0.
inline void applyLut(const float *lut, int N, const float in[3], float out[3]) {
    float p[3]; int i0[3];
    for (int k = 0; k < 3; k++) {
        float v = in[k] != in[k] ? 0.f : std::fmin(std::fmax(in[k], 0.f), 1.f) * (N - 1);
        i0[k] = std::min((int)v, N - 2);
        p[k] = v - i0[k];
    }
    auto at = [&](int dr, int dg, int db) {
        return lut + (((size_t)(i0[2] + db) * N + (i0[1] + dg)) * N + (i0[0] + dr)) * 3;
    };
    const float *c000 = at(0, 0, 0), *c111 = at(1, 1, 1);
    float r = p[0], g = p[1], b = p[2];
    const float *a, *c;   // the two middle corners of the tetrahedron
    float w0, w1, w2, w3; // weights for c000, a, c, c111
    if (r > g) {
        if (g > b)      { a = at(1,0,0); c = at(1,1,0); w0 = 1-r; w1 = r-g; w2 = g-b; w3 = b; }
        else if (r > b) { a = at(1,0,0); c = at(1,0,1); w0 = 1-r; w1 = r-b; w2 = b-g; w3 = g; }
        else            { a = at(0,0,1); c = at(1,0,1); w0 = 1-b; w1 = b-r; w2 = r-g; w3 = g; }
    } else {
        if (b > g)      { a = at(0,0,1); c = at(0,1,1); w0 = 1-b; w1 = b-g; w2 = g-r; w3 = r; }
        else if (b > r) { a = at(0,1,0); c = at(0,1,1); w0 = 1-g; w1 = g-b; w2 = b-r; w3 = r; }
        else            { a = at(0,1,0); c = at(1,1,0); w0 = 1-g; w1 = g-r; w2 = r-b; w3 = b; }
    }
    for (int k = 0; k < 3; k++) out[k] = w0 * c000[k] + w1 * a[k] + w2 * c[k] + w3 * c111[k];
}

// The hand-off frame ("Open full editor"): RGBA float rows -> half-float RGB, box-downscaled to at most maxW wide. row(y) is the
// address of row y of the W x H window (hosts may pad or flip rows), so the same code serves OFX images and a Metal read-back.
struct Frame { int w = 0, h = 0; std::vector<uint16_t> rgb; }; // half floats, bottom row first like OFX
template <class RowFn> inline Frame grabFrame(int W, int H, int maxW, RowFn row) {
    int s = std::max(1, (W + maxW - 1) / maxW);
    Frame f; f.w = W / s; f.h = H / s;
    if (f.w <= 0 || f.h <= 0) return Frame();
    f.rgb.resize((size_t)f.w * f.h * 3);
    for (int y = 0; y < f.h; y++)
        for (int x = 0; x < f.w; x++) {
            float acc[3] = {0, 0, 0};
            for (int dy = 0; dy < s; dy++) {
                const float *p = row(y * s + dy);
                if (p) p += (size_t)x * s * 4;
                for (int dx = 0; p && dx < s; dx++, p += 4)
                    for (int k = 0; k < 3; k++) acc[k] += p[k];
            }
            for (int k = 0; k < 3; k++) f.rgb[((size_t)y * f.w + x) * 3 + k] = toHalf(acc[k] / (s * s));
        }
    return f;
}

} // namespace gh
