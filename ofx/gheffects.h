// Grainhouse OFX film effects: grain, halation and bloom, a CPU port of the app's shader (index.html: glow(), grain
// in main(), glowPass()). No OFX types, so test_core can build it alone and compare it with the app.
//
// Order, as in the app: halation + bloom in scene linear BEFORE the grade, grain on the graded picture AFTER it.
// The node's grade is a LUT, so the glow is mixed into the input here and the LUT then sees the lifted picture.
// Exposure commutes with that mix (it is linear), so it is applied before and divided out again.
// shortcut: glow needs input 0 (Rec.709 data) or 1 (generic log); camera log inputs need a gamut matrix and per-camera
// curves, so they get grain only. Upgrade by sending the decode as a table in result.json.
#pragma once
#include <array>
#include <chrono>
#include <functional>
#include <thread>
#include "ghcore.h"

namespace gh {

struct Fx {
    int input = 0, fmt = 0;
    float exp = 0, hal = 0, bloom = 0, grain = 0, grainSize = 1;
    bool glow() const { return (hal > 0 || bloom > 0) && input <= 1; }
};

// Number after "key": in the grade JSON (S holds every key once).
inline float jnum(const std::string &j, const char *key, float def) {
    std::string k = std::string("\"") + key + "\":";
    size_t i = j.find(k);
    return i == std::string::npos ? def : strtof(j.c_str() + i + k.size(), nullptr);
}
inline Fx parseFx(const std::string &grade) {
    Fx f;
    f.input = (int)jnum(grade, "input", 0); f.fmt = std::min(2, std::max(0, (int)jnum(grade, "fmt", 0)));
    f.exp = jnum(grade, "exp", 0); f.hal = jnum(grade, "hal", 0); f.bloom = jnum(grade, "bloom", 0);
    f.grain = jnum(grade, "grain", 0); f.grainSize = jnum(grade, "grainSize", 1);
    return f;
}

template <class F> inline void parallelRows(int y0, int y1, F f) {
    int n = std::max(1, std::min((int)std::thread::hardware_concurrency(), y1 - y0));
    std::vector<std::thread> pool;
    for (int i = 0; i < n; i++) pool.emplace_back([=, &f] { f(y0 + (y1 - y0) * i / n, y0 + (y1 - y0) * (i + 1) / n); });
    for (auto &t : pool) t.join();
}

struct Img { int w = 0, h = 0; std::vector<float> d; Img() {} Img(int W, int H) : w(W), h(H), d((size_t)W * H * 3) {} };

// GL_LINEAR sampling with clamp to edge, uv in 0..1. C floats per texel, the first three are used.
template <int C> inline void bilin(const float *base, ptrdiff_t stride, int w, int h, float u, float v, float *o) {
    float x = u * w - .5f, y = v * h - .5f, fx0 = std::floor(x), fy0 = std::floor(y), fx = x - fx0, fy = y - fy0;
    int x0 = (int)fx0, y0 = (int)fy0, x1 = std::min(std::max(x0 + 1, 0), w - 1), y1 = std::min(std::max(y0 + 1, 0), h - 1);
    x0 = std::min(std::max(x0, 0), w - 1); y0 = std::min(std::max(y0, 0), h - 1);
    const float *a = base + y0 * stride + x0 * C, *b = base + y0 * stride + x1 * C, *c = base + y1 * stride + x0 * C, *d = base + y1 * stride + x1 * C;
    for (int k = 0; k < 3; k++) o[k] = (a[k] * (1 - fx) + b[k] * fx) * (1 - fy) + (c[k] * (1 - fx) + d[k] * fx) * fy;
}
inline void sample(const Img &im, float u, float v, float *o) { bilin<3>(im.d.data(), (ptrdiff_t)im.w * 3, im.w, im.h, u, v, o); }

// log2 / exp2 from 2048-entry tables with linear interpolation (error < 1e-7): pow() dominated the glow pass.
struct FastTables {
    float lg[2049], ex[2049];
    FastTables() { for (int i = 0; i <= 2048; i++) { lg[i] = std::log2(1.f + i / 2048.f); ex[i] = std::exp2(i / 2048.f); } }
};
inline float flog2(float x) { // x > 0, normal
    static const FastTables T;
    uint32_t b; std::memcpy(&b, &x, 4);
    float f = (b & 0x7fffff) * (2048.f / 8388608.f); int i = (int)f;
    return (float)((int)(b >> 23) - 127) + T.lg[i] + (T.lg[i + 1] - T.lg[i]) * (f - i);
}
inline float fexp2(float y) {
    static const FastTables T;
    y = std::min(std::max(y, -126.f), 126.f);
    float fl = std::floor(y), f = (y - fl) * 2048.f; int i = std::min((int)f, 2047);
    uint32_t b = (uint32_t)((int)fl + 127) << 23; float p; std::memcpy(&p, &b, 4);
    return p * (T.ex[i] + (T.ex[i + 1] - T.ex[i]) * (f - i));
}
inline float fpow(float x, float e) { return x <= 1e-9f ? 0.f : fexp2(e * flog2(x)); }
// Rec.709-data gamma 2.4 as 4096-entry tables: x^2.4 over 0..1, and x^(1/2.4) over sqrt(x) (steep at 0, so the table is on sqrt).
// Values outside 0..1 take the slow path (to-linear) or clamp (from-linear: the LUT clamps its input to 1 anyway).
struct GammaTables {
    float up[4097], down[4097];
    GammaTables() { for (int i = 0; i <= 4096; i++) { up[i] = std::pow(i / 4096.f, 2.4f); down[i] = std::pow(i / 4096.f, 2 / 2.4f); } }
};
inline float toLin(int input, float c) {
    if (input != 0) return .18f * fexp2((c - .41f) * 16.f);
    static const GammaTables T;
    if (!(c > 0.f)) return 0.f;
    if (c >= 1.f) return fpow(c, 2.4f);
    float f = c * 4096.f; int i = (int)f;
    return T.up[i] + (T.up[i + 1] - T.up[i]) * (f - i);
}
inline float fromLin(int input, float l) {
    if (input != 0) return flog2(std::max(l, 1e-9f) / .18f) / 16.f + .41f;
    static const GammaTables T;
    if (!(l > 0.f)) return 0.f;
    float f = std::min(std::sqrt(l), 1.f) * 4096.f; int i = std::min((int)f, 4095);
    return T.down[i] + (T.down[i + 1] - T.down[i]) * (f - i);
}
inline float smooth(float a, float b, float x) { float t = std::min(std::max((x - a) / (b - a), 0.f), 1.f); return t * t * (3 - 2 * t); }

// 25-tap Gaussian, 4 taps per sigma, linear sampling between texels (clamp to edge); sigma in uv units.
// Matches blur() in glowPass(). The taps sit on the row (x) or column (y) of the output texel, so only one axis interpolates.
inline const std::array<float, 25> &gaussW() {
    static const std::array<float, 25> w = [] { std::array<float, 25> t; float W = 0; for (int i = -12; i <= 12; i++) { t[i + 12] = std::exp(-(float)(i * i) / 32.f); W += t[i + 12]; } for (auto &v : t) v /= W; return t; }();
    return w;
}
inline Img blurAxis(const Img &in, float sigma, bool alongX) {
    Img out(in.w, in.h);
    const auto &wt = gaussW();
    int n = alongX ? in.w : in.h;
    float st = sigma / 4 * n; // tap spacing in texels: each tap = integer shift + a constant fraction, so no floor() per pixel
    int di[25]; float wa[25], wb[25]; int reach = 0;
    for (int i = -12; i <= 12; i++) {
        float f = i * st, f0 = std::floor(f), fr = f - f0;
        di[i + 12] = (int)f0; wa[i + 12] = wt[i + 12] * (1 - fr); wb[i + 12] = wt[i + 12] * fr;
        reach = std::max(reach, std::max(std::abs((int)f0), std::abs((int)f0 + 1)));
    }
    const float *src = in.d.data(); float *dst = out.d.data();
    auto clampedPx = [&](int x, int y) { // scalar, edge-safe
        float acc[3] = {0, 0, 0};
        for (int t = 0; t < 25; t++) {
            int a = alongX ? std::min(std::max(x + di[t], 0), in.w - 1) : x, b = alongX ? std::min(std::max(x + di[t] + 1, 0), in.w - 1) : x;
            int c = alongX ? y : std::min(std::max(y + di[t], 0), in.h - 1), d = alongX ? y : std::min(std::max(y + di[t] + 1, 0), in.h - 1);
            const float *pa = src + ((size_t)c * in.w + a) * 3, *pb = src + ((size_t)d * in.w + b) * 3;
            for (int k = 0; k < 3; k++) acc[k] += wa[t] * pa[k] + wb[t] * pb[k];
        }
        for (int k = 0; k < 3; k++) dst[((size_t)y * in.w + x) * 3 + k] = acc[k];
    };
    parallelRows(0, in.h, [&](int y0, int y1) {
        for (int y = y0; y < y1; y++) {
            bool rowEdge = !alongX && (y < reach || y >= in.h - reach);
            int x0 = alongX ? std::min(reach, in.w) : 0, x1 = alongX ? std::max(in.w - reach, x0) : in.w;
            if (rowEdge) { for (int x = 0; x < in.w; x++) clampedPx(x, y); continue; }
            if (alongX) { for (int x = 0; x < x0; x++) clampedPx(x, y); for (int x = x1; x < in.w; x++) clampedPx(x, y); }
            // interior: contiguous floats j = x * 3 + k, 25 taps of two neighbours each
            float *o = dst + ((size_t)y * in.w + x0) * 3;
            int cnt = (x1 - x0) * 3;
            for (int j = 0; j < cnt; j++) o[j] = 0;
            for (int t = 0; t < 25; t++) {
                const float *pa = alongX ? src + ((size_t)y * in.w + x0 + di[t]) * 3 : src + ((size_t)(y + di[t]) * in.w) * 3;
                const float *pb = alongX ? pa + 3 : pa + (size_t)in.w * 3;
                for (int j = 0; j < cnt; j++) o[j] += wa[t] * pa[j] + wb[t] * pb[j];
            }
        }
    });
    return out;
}
inline Img blurX(const Img &in, float sigma) { return blurAxis(in, sigma, true); }
inline Img blurY(const Img &in, float sigma) { return blurAxis(in, sigma, false); }

inline Img box2(const Img &in) { // GL mip level: floor(size / 2), box average
    Img o(std::max(1, in.w / 2), std::max(1, in.h / 2));
    for (int y = 0; y < o.h; y++)
        for (int x = 0; x < o.w; x++)
            for (int k = 0; k < 3; k++) {
                int x1 = std::min(2 * x + 1, in.w - 1), y1 = std::min(2 * y + 1, in.h - 1);
                o.d[((size_t)y * o.w + x) * 3 + k] = .25f * (in.d[((size_t)(2 * y) * in.w + 2 * x) * 3 + k] + in.d[((size_t)(2 * y) * in.w + x1) * 3 + k] +
                    in.d[((size_t)y1 * in.w + 2 * x) * 3 + k] + in.d[((size_t)y1 * in.w + x1) * 3 + k]);
            }
    return o;
}

inline const float kGateMM[3] = {24.89f, 12.52f, 5.79f}; // Super 35, Super 16, Super 8

struct Glow { Img H, B; }; // H: halation mix of the three reflections, B: bloom

// The frame in scene linear at <= 540 rows (4 bilinear taps against aliasing), then the blurs.
inline void buildGlow(const float *src, ptrdiff_t stride, int w, int h, const Fx &fx, Glow &g) {
    int hh = std::min(540, h), ww = std::max(1, (int)std::lround((double)w * hh / h));
    float k = std::exp2(fx.exp);
    Img E(ww, hh);
    parallelRows(0, hh, [&](int y0, int y1) {
        for (int y = y0; y < y1; y++)
            for (int x = 0; x < ww; x++) {
                float s[3] = {0, 0, 0}, t[3];
                for (int i = 0; i < 4; i++) {
                    bilin<4>(src, stride, w, h, (x + .5f + ((i & 1) * 2 - 1) * .25f) / ww, (y + .5f + ((i >> 1) * 2 - 1) * .25f) / hh, t);
                    float l[3], m = 0;
                    for (int c = 0; c < 3; c++) { l[c] = toLin(fx.input, t[c]) * k; m = std::max(m, l[c]); }
                    float r = fx.input == 0 ? 1 + 2 * smooth(.85f, 1.f, m) : 1.f; // clipped display white: rebuild ~1.6 EV of highlight
                    for (int c = 0; c < 3; c++) s[c] += l[c] * r;
                }
                for (int c = 0; c < 3; c++) E.d[((size_t)y * ww + x) * 3 + c] = std::min(s[c] * .25f, 64.f);
            }
    });
    float asp = (float)w / h;
    if (fx.hal > 0) { // each reflection blurs the last again: sigma 65 um * sqrt(k)
        float sx = .065f / kGateMM[fx.fmt];
        Img h1 = blurY(blurX(E, sx), sx * asp), h2 = blurY(blurX(h1, sx), sx * asp), h3 = blurY(blurX(h2, sx), sx * asp);
        g.H = Img(ww, hh);
        for (size_t i = 0; i < g.H.d.size(); i++) g.H.d[i] = (h1.d[i] + .5f * h2.d[i] + .25f * h3.d[i]) / 1.75f;
    }
    if (fx.bloom > 0) g.B = blurY(blurX(box2(box2(E)), .03f / asp), .03f); // lens glare, 3% of the height
}

inline float vhash(float px, float py) {
    auto fr = [](float x) { return x - std::floor(x); };
    float a = fr(px * .1031f), b = fr(py * .1031f), c = a; // p3 = fract(p.xyx * .1031)
    float d = a * (b + 33.33f) + b * (c + 33.33f) + c * (a + 33.33f); // dot(p3, p3.yzx + 33.33)
    a += d; b += d; c += d;
    return fr((a + b) * c);
}
inline float vnoise(float px, float py) {
    float ix = std::floor(px), iy = std::floor(py), fx = px - ix, fy = py - iy;
    fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
    float a = vhash(ix, iy), b = vhash(ix + 1, iy), c = vhash(ix, iy + 1), d = vhash(ix + 1, iy + 1);
    return (a + (b - a) * fx) + ((c + (d - c) * fx) - (a + (b - a) * fx)) * fy - .5f;
}
inline float grainN(float px, float py) { return vnoise(px, py) + .5f * vnoise(px * 1.97f + 41.7f, py * 1.97f + 13.1f); }

// sqrt of the negative density (gamma 0.6) as a function of the display value: the grain depends on nothing else.
inline const std::vector<float> &sqrtDensityTable() {
    static const std::vector<float> t = [] { std::vector<float> v(8193); for (int i = 0; i <= 8192; i++) { float cl = i / 8192.f, l = std::pow(cl, 2.4f);
        v[i] = std::sqrt(std::min(std::max(.03f + .6f * std::log(std::max(l, 1e-5f) / .0007f) / std::log(10.f), .03f), 2.2f)); } return v; }();
    return t;
}

// Bilinear upsampling of a reduced image to the frame: per-axis taps computed once, not per pixel.
struct Axis { std::vector<int> i0, i1; std::vector<float> f;
    Axis(int out, int in) : i0(out), i1(out), f(out) { for (int x = 0; x < out; x++) { float t = (x + .5f) / out * in - .5f, fl = std::floor(t);
        f[x] = t - fl; i0[x] = std::min(std::max((int)fl, 0), in - 1); i1[x] = std::min(std::max((int)fl + 1, 0), in - 1); } } };
inline void upRow(const Img &im, const Axis &ax, int y0, int y1, float fy, int w, float *o) { // one output row, 3 floats per pixel
    const float *r0 = im.d.data() + (size_t)y0 * im.w * 3, *r1 = im.d.data() + (size_t)y1 * im.w * 3;
    for (int x = 0; x < w; x++) { float fx = ax.f[x]; const float *a = r0 + ax.i0[x] * 3, *b = r0 + ax.i1[x] * 3, *c = r1 + ax.i0[x] * 3, *d = r1 + ax.i1[x] * 3;
        for (int k = 0; k < 3; k++) o[x * 3 + k] = (a[k] + (b[k] - a[k]) * fx) * (1 - fy) + (c[k] + (d[k] - c[k]) * fx) * fy; }
}

struct Timing { double glowMs = 0, passMs = 0; };

// One frame: src RGBA float rows (stride in floats, bottom row first), dst the same. lut may be null (identity).
// seed: frame time, so the pattern changes every frame; 0 is a still.
inline void renderFx(const float *src, ptrdiff_t sStride, float *dst, ptrdiff_t dStride, int w, int h, const float *lut, int N,
                     const Fx &fx, float amount, float seed, Timing *tm = nullptr) {
    using clk = std::chrono::steady_clock;
    auto t0 = clk::now();
    Glow g;
    bool glow = fx.glow();
    if (glow) buildGlow(src, sStride, w, h, fx, g);
    auto t1 = clk::now();
    float k = std::exp2(fx.exp), halS[3] = {.2f * fx.hal, .06f * fx.hal, 0.f}, um = kGateMM[fx.fmt] * 1000.f / w;
    float gPx[3] = {std::max(13 * fx.grainSize / um, .05f), std::max(13 * fx.grainSize / um, .05f), std::max(26 * fx.grainSize / um, .05f)};
    auto fr = [](float x) { return x - std::floor(x); };
    float sdx = fr(seed * .1234f) * 997.f, sdy = fr(seed * .4321f) * 661.f;
    Axis axH(glow && fx.hal > 0 ? w : 1, std::max(1, g.H.w)), axB(glow && fx.bloom > 0 ? w : 1, std::max(1, g.B.w));
    const float *sdt = sqrtDensityTable().data(), ninv[3] = {1 / std::sqrt(1 + 1 / (gPx[0] * gPx[0])), 1 / std::sqrt(1 + 1 / (gPx[1] * gPx[1])), 1 / std::sqrt(1 + 1 / (gPx[2] * gPx[2]))};
    parallelRows(0, h, [&](int y0, int y1) {
        std::vector<float> nzv(fx.grain > 0 ? (size_t)4 * w : 0), hrow(glow && fx.hal > 0 ? (size_t)w * 3 : 0), brow(glow && fx.bloom > 0 ? (size_t)w * 3 : 0);
        float *nz[4] = {nzv.data(), nzv.data() + w, nzv.data() + 2 * (size_t)w, nzv.data() + 3 * (size_t)w};
        for (int y = y0; y < y1; y++) {
            const float *s = src + y * sStride; float *d = dst + y * dStride;
            if (glow) { // glow images sampled at this row, once per row
                float v = (y + .5f) / h;
                if (fx.hal > 0) { float t = v * g.H.h - .5f, fl = std::floor(t); upRow(g.H, axH, std::min(std::max((int)fl, 0), g.H.h - 1), std::min(std::max((int)fl + 1, 0), g.H.h - 1), t - fl, w, hrow.data()); }
                if (fx.bloom > 0) { float t = v * g.B.h - .5f, fl = std::floor(t); upRow(g.B, axB, std::min(std::max((int)fl, 0), g.B.h - 1), std::min(std::max((int)fl + 1, 0), g.B.h - 1), t - fl, w, brow.data()); }
            }
            if (fx.grain > 0) { // the four noise fields of this row, one simple loop each so the compiler can vectorise them
                float py = y + .5f;
                for (int x = 0; x < w; x++) nz[0][x] = grainN((x + .5f) / gPx[0] + sdx, py / gPx[0] + sdy);
                for (int x = 0; x < w; x++) nz[1][x] = grainN((x + .5f) / gPx[1] + sdx + 311.7f, py / gPx[1] + sdy + 71.3f);
                for (int x = 0; x < w; x++) nz[2][x] = grainN((x + .5f) / gPx[2] + sdx + 57.1f, py / gPx[2] + sdy + 577.3f);
                for (int x = 0; x < w; x++) nz[3][x] = grainN((x + .5f) / gPx[1] + sdx + 901.3f, py / gPx[1] + sdy + 13.7f);
            }
            for (int x = 0; x < w; x++, s += 4, d += 4) {
                float in[3] = {s[0], s[1], s[2]}, o[3];
                if (glow) {
                    float l[3];
                    for (int c = 0; c < 3; c++) l[c] = toLin(fx.input, in[c]) * k;
                    if (fx.hal > 0) {
                        const float *a = &hrow[x * 3];
                        for (int c = 0; c < 3; c++) l[c] = (l[c] + halS[c] * a[c]) / (1 + halS[c]);
                    }
                    if (fx.bloom > 0) {
                        const float *bl = &brow[x * 3];
                        for (int c = 0; c < 3; c++) l[c] += (bl[c] - l[c]) * fx.bloom * .15f;
                    }
                    for (int c = 0; c < 3; c++) in[c] = fromLin(fx.input, l[c] / k);
                }
                if (lut) applyLut(lut, N, in, o); else { o[0] = in[0]; o[1] = in[1]; o[2] = in[2]; }
                if (fx.grain > 0) { // grain in negative density, on a lattice in um of the film format
                    float cl[3], nn[3] = {nz[0][x], nz[1][x], nz[2][x]}, sh = nz[3][x];
                    for (int c = 0; c < 3; c++) { nn[c] = (.7f * nn[c] + .3f * sh) * ninv[c]; cl[c] = std::min(std::max(o[c], 0.f), 1.f); }
                    float yl = .2126f * cl[0] + .7152f * cl[1] + .0722f * cl[2], roll = 1 - .7f * smooth(.7f, 1.f, yl);
                    static const float amp[3] = {1.f, 1.f, 1.4f};
                    for (int c = 0; c < 3; c++) {
                        float f = cl[c] * 8192.f, i0 = std::min(std::floor(f), 8191.f), sd = sdt[(int)i0] + (sdt[(int)i0 + 1] - sdt[(int)i0]) * (f - i0);
                        float sg = fx.grain * .28f * amp[c] * sd * roll;
                        o[c] = cl[c] * fexp2(sg * nn[c] * (3.3219f / .6f / 2.4f)); // pow(l * exp2(a), 1/2.4) = cl * exp2(a / 2.4)
                    }
                }
                for (int c = 0; c < 3; c++) d[c] = s[c] + (std::min(std::max(o[c], 0.f), 1.f) - s[c]) * amount;
                d[3] = s[3];
            }
        }
    });
    if (tm) { auto t2 = clk::now(); tm->glowMs = std::chrono::duration<double, std::milli>(t1 - t0).count(); tm->passMs = std::chrono::duration<double, std::milli>(t2 - t1).count(); }
}

} // namespace gh
