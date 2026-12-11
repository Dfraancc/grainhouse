// Grainhouse OFX film effects: grain, halation and bloom, a CPU port of the app's shader (index.html: glow(), grain
// in main(), glowPass()). No OFX types, so test_core can build it alone and compare it with the app.
//
// Order, as in the app: halation + bloom in scene linear BEFORE the grade, grain on the graded picture AFTER it.
// The node's grade is a LUT, so the glow is mixed into the input here and the LUT then sees the lifted picture.
// Exposure commutes with that mix (it is linear), so it is applied before and divided out again.
// Camera log inputs: the app sends the decode as a 1D table (code -> camera linear, same for R, G, B) and the 3x3 gamut
// matrix in the grade ("fxDec"); the node inverts the table once into a log2 lookup. Rec.709 data (input 0) is plain gamma 2.4.
// Glow can push a pixel past 1.0 at the LUT input: the LUT is continued from its last cell with a damped slope (applyLutExt).
// Glow after the LUT in display space was tried and is 10-40x further from the app (RMS 1e-2 .. 5e-2), so it is not used.
#pragma once
#include <array>
#include <chrono>
#include <condition_variable>
#include <mutex>
#include <functional>
#include <memory>
#include <thread>
#include "ghcore.h"

namespace gh {

// Camera decode: table t[0..N-1] (code i/(N-1) -> linear), matrix m (camera -> Rec.709, row-major) and its inverse,
// and the table inverted over log2(x) in [-24, 8) for the way back.
struct Dec {
    std::vector<float> t, inv;
    float m[9] = {1, 0, 0, 0, 1, 0, 0, 0, 1}, mi[9] = {1, 0, 0, 0, 1, 0, 0, 0, 1};
    bool ok = false;
    static constexpr int kInv = 4096;
    static constexpr float kLo = -24.f, kSpan = 32.f;
    void build(std::vector<float> table, const std::vector<float> &colMajor) {
        t = std::move(table);
        if (t.size() < 16 || colMajor.size() != 9) return;
        for (size_t i = 1; i < t.size(); i++) t[i] = std::max(t[i], t[i - 1] + 1e-9f); // strictly increasing, so it inverts
        for (int r = 0; r < 3; r++) for (int c = 0; c < 3; c++) m[r * 3 + c] = colMajor[c * 3 + r];
        float a = m[0], b = m[1], c = m[2], d = m[3], e = m[4], f = m[5], g = m[6], h = m[7], i = m[8];
        float A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g, det = a * A + b * B + c * C;
        if (std::fabs(det) < 1e-9f) return;
        float id = 1 / det, M[9] = {A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d};
        for (int k = 0; k < 9; k++) mi[k] = M[k] * id;
        inv.resize(kInv);
        for (int j = 0; j < kInv; j++) { // binary search of 2^u in the table
            float x = std::exp2(kLo + kSpan * j / (kInv - 1));
            size_t lo = 0, hi = t.size() - 1;
            if (x <= t[0]) { inv[j] = 0; continue; }
            if (x >= t[hi]) { inv[j] = 1; continue; }
            while (hi - lo > 1) { size_t mid = (lo + hi) / 2; (t[mid] <= x ? lo : hi) = mid; }
            inv[j] = (lo + (x - t[lo]) / (t[hi] - t[lo])) / (t.size() - 1);
        }
        ok = true;
    }
    float decode(float c) const { // linear interpolation, code clamped to 0..1
        float f = std::min(std::max(c, 0.f), 1.f) * (t.size() - 1); int i = std::min((int)f, (int)t.size() - 2);
        return t[i] + (t[i + 1] - t[i]) * (f - i);
    }
    float encode(float x) const;
};

struct Fx {
    int input = 0, fmt = 0;
    float exp = 0, hal = 0, bloom = 0, grain = 0, grainSize = 1, vig = 0;
    float extSlope = .5f; // share of the last LUT cell's slope that continues past 1.0 (0: clamp, 1: straight on). Measured vs the app: hal likes 1, bloom likes 0
    std::shared_ptr<const Dec> dec; // camera inputs (>= 1)
    bool glow() const { return (hal > 0 || bloom > 0) && (input == 0 || (dec && dec->ok)); }
};

// Number after "key": in the grade JSON (S holds every key once).
inline float jnum(const std::string &j, const char *key, float def) {
    std::string k = std::string("\"") + key + "\":";
    size_t i = j.find(k);
    return i == std::string::npos ? def : strtof(j.c_str() + i + k.size(), nullptr);
}
inline std::vector<float> jarr(const std::string &j, const char *key) { // "key":[a,b,c]
    std::vector<float> v;
    size_t i = j.find(std::string("\"") + key + "\":[");
    if (i == std::string::npos) return v;
    const char *p = j.c_str() + j.find('[', i) + 1;
    while (*p && *p != ']') { char *e; v.push_back(strtof(p, &e)); if (e == p) break; p = e; while (*p == ',' || *p == ' ') p++; }
    return v;
}
inline Fx parseFx(const std::string &grade) {
    Fx f;
    f.input = (int)jnum(grade, "input", 0); f.fmt = std::min(2, std::max(0, (int)jnum(grade, "fmt", 0)));
    f.exp = jnum(grade, "exp", 0); f.hal = jnum(grade, "hal", 0); f.bloom = jnum(grade, "bloom", 0);
    f.grain = jnum(grade, "grain", 0); f.grainSize = jnum(grade, "grainSize", 1); f.vig = jnum(grade, "vig", 0);
    if (f.input >= 1) { auto d = std::make_shared<Dec>(); d->build(jarr(grade, "dec"), jarr(grade, "mat")); if (d->ok) f.dec = d; }
    return f;
}

// Persistent worker threads: a frame makes ~14 parallel passes, and spawning threads for each cost milliseconds.
class Pool {
    std::vector<std::thread> th_;
    std::mutex m_; std::condition_variable cv_, done_;
    std::function<void(int)> job_; int next_ = 0, total_ = 0, running_ = 0; bool quit_ = false;
    void work() {
        std::unique_lock<std::mutex> l(m_);
        for (;;) {
            cv_.wait(l, [&] { return quit_ || next_ < total_; });
            if (quit_) return;
            int i = next_++; running_++;
            l.unlock(); job_(i); l.lock();
            if (--running_ == 0 && next_ >= total_) done_.notify_all();
        }
    }
public:
    Pool() { unsigned n = std::max(1u, std::thread::hardware_concurrency()); for (unsigned i = 0; i < n; i++) th_.emplace_back([this] { work(); }); }
    ~Pool() { { std::lock_guard<std::mutex> l(m_); quit_ = true; } cv_.notify_all(); for (auto &t : th_) t.join(); }
    unsigned size() const { return (unsigned)th_.size(); }
    void run(int n, const std::function<void(int)> &f) { // f(0..n-1), blocks until all are done; one caller at a time per pool
        std::unique_lock<std::mutex> l(m_);
        job_ = f; next_ = 0; total_ = n; cv_.notify_all();
        done_.wait(l, [&] { return next_ >= total_ && running_ == 0; });
        total_ = 0;
    }
};
inline Pool &pool() { static Pool p; return p; }
inline std::mutex &poolLock() { static std::mutex m; return m; } // Resolve may render two frames at once: they take turns

template <class F> inline void parallelRows(int y0, int y1, F f) {
    int n = std::max(1, std::min((int)pool().size(), y1 - y0));
    std::lock_guard<std::mutex> g(poolLock());
    pool().run(n, [&](int i) { f(y0 + (y1 - y0) * i / n, y0 + (y1 - y0) * (i + 1) / n); });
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

struct GammaTables { // x^2.4 over 0..1, and x^(1/2.4) over sqrt(x) (steep at 0, so that table is on sqrt)
    float up[4097], down[4097];
    GammaTables() { for (int i = 0; i <= 4096; i++) { up[i] = std::pow(i / 4096.f, 2.4f); down[i] = std::pow(i / 4096.f, 2 / 2.4f); } }
};
// log2 / exp2 from 2048-entry tables with linear interpolation (error < 1e-7): pow() dominated the glow pass.
struct FastTables {
    float lg[2049], ex[2049];
    FastTables() { for (int i = 0; i <= 2048; i++) { lg[i] = std::log2(1.f + i / 2048.f); ex[i] = std::exp2(i / 2048.f); } }
};
inline const FastTables kFast;
inline const GammaTables kGamma;
inline float flog2(float x) { // x > 0, normal
    uint32_t b; std::memcpy(&b, &x, 4);
    float f = (b & 0x7fffff) * (2048.f / 8388608.f); int i = (int)f;
    return (float)((int)(b >> 23) - 127) + kFast.lg[i] + (kFast.lg[i + 1] - kFast.lg[i]) * (f - i);
}
inline float fexp2(float y) {
    y = std::min(std::max(y, -126.f), 126.f);
    float fl = std::floor(y), f = (y - fl) * 2048.f; int i = std::min((int)f, 2047);
    uint32_t b = (uint32_t)((int)fl + 127) << 23; float p; std::memcpy(&p, &b, 4);
    return p * (kFast.ex[i] + (kFast.ex[i + 1] - kFast.ex[i]) * (f - i));
}
inline float fpow(float x, float e) { return x <= 1e-9f ? 0.f : fexp2(e * flog2(x)); }
inline float toLinG(float c) { // gamma 2.4
    if (!(c > 0.f)) return 0.f;
    if (c >= 1.f) return fpow(c, 2.4f);
    float f = c * 4096.f; int i = (int)f;
    return kGamma.up[i] + (kGamma.up[i + 1] - kGamma.up[i]) * (f - i);
}
inline float fromLinG(float l) { // past 1.0 the code goes past 1.0 too: applyLutExt continues the LUT there
    if (!(l > 0.f)) return 0.f;
    if (l >= 1.f) return fpow(l, 1 / 2.4f);
    float f = std::sqrt(l) * 4096.f; int i = std::min((int)f, 4095);
    return kGamma.down[i] + (kGamma.down[i + 1] - kGamma.down[i]) * (f - i);
}
inline float Dec::encode(float x) const { // linear (camera primaries) -> code, over log2(x)
    if (x <= t[0]) return 0.f;
    float f = (flog2(x) - kLo) * ((kInv - 1) / kSpan);
    if (f >= kInv - 1) return 1.f;
    f = std::max(f, 0.f);
    int i = (int)f;
    return inv[i] + (inv[i + 1] - inv[i]) * (f - i);
}
// Input code -> scene linear Rec.709 (before exposure), and back. Out-of-gamut results from the matrix can be negative: the
// way back clamps them to 0.
inline void toLin3(const Fx &fx, const float c[3], float o[3]) {
    if (fx.input == 0 || !fx.dec) { for (int k = 0; k < 3; k++) o[k] = toLinG(c[k]); return; }
    const Dec &d = *fx.dec; float x[3] = {d.decode(c[0]), d.decode(c[1]), d.decode(c[2])};
    for (int r = 0; r < 3; r++) o[r] = d.m[r * 3] * x[0] + d.m[r * 3 + 1] * x[1] + d.m[r * 3 + 2] * x[2];
}
inline void fromLin3(const Fx &fx, const float l[3], float o[3]) {
    if (fx.input == 0 || !fx.dec) { for (int k = 0; k < 3; k++) o[k] = fromLinG(l[k]); return; }
    const Dec &d = *fx.dec;
    for (int r = 0; r < 3; r++) o[r] = d.encode(d.mi[r * 3] * l[0] + d.mi[r * 3 + 1] * l[1] + d.mi[r * 3 + 2] * l[2]);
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
                    toLin3(fx, t, l);
                    for (int c = 0; c < 3; c++) { l[c] *= k; m = std::max(m, l[c]); }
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
inline void upRow(const Img &im, const Axis &ax, int y0, int y1, float fy, int w, float *o) { // one output row, planar: o[k * w + x]
    const float *r0 = im.d.data() + (size_t)y0 * im.w * 3, *r1 = im.d.data() + (size_t)y1 * im.w * 3;
    for (int x = 0; x < w; x++) { float fx = ax.f[x]; const float *a = r0 + ax.i0[x] * 3, *b = r0 + ax.i1[x] * 3, *c = r1 + ax.i0[x] * 3, *d = r1 + ax.i1[x] * 3;
        for (int k = 0; k < 3; k++) o[(size_t)k * w + x] = (a[k] + (b[k] - a[k]) * fx) * (1 - fy) + (c[k] + (d[k] - c[k]) * fx) * fy; }
}

// Branch-free, table-free log2 / exp2 (Cephes minimax, relative error ~1e-7): the compiler vectorises loops made of these,
// which the table versions above (gathers) block. x must be > 0 and normal for plog2; plexp2 clamps its input to +-126.
inline float plog2(float x) {
    uint32_t b; std::memcpy(&b, &x, 4);
    float e = (float)((int)(b >> 23) - 127), m; uint32_t mb = (b & 0x7fffffu) | 0x3f800000u; std::memcpy(&m, &mb, 4); // m in [1, 2)
    bool hi = m > 1.41421356f; m = hi ? m * .5f : m; e += hi ? 1.f : 0.f;
    float t = m - 1.f, p = 7.0376836292E-2f;
    p = p * t - 1.1514610310E-1f; p = p * t + 1.1676998740E-1f; p = p * t - 1.2420140846E-1f; p = p * t + 1.4249322787E-1f;
    p = p * t - 1.6668057665E-1f; p = p * t + 2.0000714765E-1f; p = p * t - 2.4999993993E-1f; p = p * t + 3.3333331174E-1f;
    float t2 = t * t, ln = t + (t2 * t * p - .5f * t2);
    return e + ln * 1.44269504089f;
}
inline float plexp2(float y) {
    y = std::min(std::max(y, -126.f), 126.f);
    float fl = std::floor(y), z = y - fl;
    float p = 1.535336188319500E-4f;
    p = p * z + 1.339887440266574E-3f; p = p * z + 9.618437357674640E-3f; p = p * z + 5.550332471162809E-2f;
    p = p * z + 2.402264791363012E-1f; p = p * z + 6.931472028550421E-1f; p = p * z + 1.f;
    uint32_t eb = (uint32_t)((int)fl + 127) << 23; float sc; std::memcpy(&sc, &eb, 4);
    return p * sc;
}
inline float plinG(float c) { return c > 0.f ? plexp2(2.4f * plog2(std::max(c, 1e-30f))) : 0.f; }        // gamma 2.4 to linear
inline float pdecG(float l) { return l > 0.f ? plexp2(plog2(std::max(l, 1e-30f)) * (1 / 2.4f)) : 0.f; } // and back

// applyLut clamps its input to 1. Glow can lift a pixel past that: continue each overshooting channel along the slope of the last LUT cell.
inline void applyLutExt(const float *lut, int N, const float in[3], float out[3], float slope) {
    applyLut(lut, N, in, out);
    if (!(in[0] > 1.f || in[1] > 1.f || in[2] > 1.f)) return;
    float h = 1.f / (N - 1), c[3] = {std::min(in[0], 1.f), std::min(in[1], 1.f), std::min(in[2], 1.f)}, add[3] = {0, 0, 0};
    for (int k = 0; k < 3; k++) {
        if (!(in[k] > 1.f)) continue;
        float a[3] = {c[0], c[1], c[2]}, ob[3];
        a[k] = 1.f - h;
        applyLut(lut, N, a, ob);
        for (int j = 0; j < 3; j++) add[j] += (out[j] - ob[j]) / h * (in[k] - 1.f) * slope;
    }
    for (int j = 0; j < 3; j++) out[j] += add[j];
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
    const bool rec709 = fx.input == 0 || !fx.dec; // gamma 2.4 path: table-free and vectorised; camera log decodes through tables per pixel
    parallelRows(0, h, [&](int y0, int y1) {
        const size_t W = (size_t)w;
        std::vector<float> P(3 * W), Q(3 * W), L(glow ? 3 * W : 0), vgv(fx.vig > 0 ? W : 0), nzv(fx.grain > 0 ? 4 * W : 0), hrow(glow && fx.hal > 0 ? 3 * W : 0), brow(glow && fx.bloom > 0 ? 3 * W : 0);
        float *nz[4] = {nzv.data(), nzv.data() + W, nzv.data() + 2 * W, nzv.data() + 3 * W};
        float *p0 = P.data(), *p1 = p0 + W, *p2 = p1 + W, *q0 = Q.data(), *q1 = q0 + W, *q2 = q1 + W;
        for (int y = y0; y < y1; y++) {
            const float *s = src + y * sStride; float *d = dst + y * dStride;
            if (glow) { // glow images sampled at this row, once per row
                float v = (y + .5f) / h;
                if (fx.hal > 0) { float t = v * g.H.h - .5f, fl = std::floor(t); upRow(g.H, axH, std::min(std::max((int)fl, 0), g.H.h - 1), std::min(std::max((int)fl + 1, 0), g.H.h - 1), t - fl, w, hrow.data()); }
                if (fx.bloom > 0) { float t = v * g.B.h - .5f, fl = std::floor(t); upRow(g.B, axB, std::min(std::max((int)fl, 0), g.B.h - 1), std::min(std::max((int)fl + 1, 0), g.B.h - 1), t - fl, w, brow.data()); }
            }
            if (fx.vig > 0) { // vignette gain of this row: mix(1, smoothstep(1.1, .25, distance from centre), vig), aspect-correct
                float qy = (y + .5f) / h - .5f, asp = (float)w / h;
                for (int x = 0; x < w; x++) { float qx = ((x + .5f) / w - .5f) * asp;
                    vgv[x] = 1 + (smooth(1.1f, .25f, std::sqrt(qx * qx + qy * qy)) - 1) * fx.vig; }
            }
            if (fx.grain > 0) { // the four noise fields of this row, one simple loop each so the compiler can vectorise them
                float py = y + .5f;
                for (int x = 0; x < w; x++) nz[0][x] = grainN((x + .5f) / gPx[0] + sdx, py / gPx[0] + sdy);
                for (int x = 0; x < w; x++) nz[1][x] = grainN((x + .5f) / gPx[1] + sdx + 311.7f, py / gPx[1] + sdy + 71.3f);
                for (int x = 0; x < w; x++) nz[2][x] = grainN((x + .5f) / gPx[2] + sdx + 57.1f, py / gPx[2] + sdy + 577.3f);
                for (int x = 0; x < w; x++) nz[3][x] = grainN((x + .5f) / gPx[1] + sdx + 901.3f, py / gPx[1] + sdy + 13.7f);
            }
            for (int x = 0; x < w; x++) { p0[x] = s[4 * (size_t)x]; p1[x] = s[4 * (size_t)x + 1]; p2[x] = s[4 * (size_t)x + 2]; }
            if (glow) { // halation and bloom in scene linear light: energy-preserving, flat areas stay the same
                float *lc[3] = {L.data(), L.data() + W, L.data() + 2 * W}, *pc[3] = {p0, p1, p2};
                if (rec709) for (int c = 0; c < 3; c++) for (int x = 0; x < w; x++) lc[c][x] = plinG(pc[c][x]);
                else for (int x = 0; x < w; x++) { float in[3] = {p0[x], p1[x], p2[x]}, l[3]; toLin3(fx, in, l); lc[0][x] = l[0]; lc[1][x] = l[1]; lc[2][x] = l[2]; }
                for (int c = 0; c < 3; c++) {
                    float *l = lc[c]; const float *hr = hrow.empty() ? nullptr : &hrow[c * W], *br = brow.empty() ? nullptr : &brow[c * W], hs = halS[c], bk = fx.bloom * .15f;
                    for (int x = 0; x < w; x++) {
                        float v = l[x] * k;
                        if (hr) v = (v + hs * hr[x]) / (1 + hs);
                        if (br) v += (br[x] - v) * bk;
                        l[x] = v / k;
                    }
                }
                if (rec709) for (int c = 0; c < 3; c++) for (int x = 0; x < w; x++) pc[c][x] = pdecG(lc[c][x]);
                else for (int x = 0; x < w; x++) { float l[3] = {lc[0][x], lc[1][x], lc[2][x]}, back[3]; fromLin3(fx, l, back); p0[x] = back[0]; p1[x] = back[1]; p2[x] = back[2]; }
            }
            if (lut) for (int x = 0; x < w; x++) { float in[3] = {p0[x], p1[x], p2[x]}, o[3]; applyLutExt(lut, N, in, o, fx.extSlope); q0[x] = o[0]; q1[x] = o[1]; q2[x] = o[2]; }
            else for (size_t i = 0; i < 3 * W; i++) Q[i] = P[i];
            if (fx.vig > 0) for (int x = 0; x < w; x++) { q0[x] *= vgv[x]; q1[x] *= vgv[x]; q2[x] *= vgv[x]; }
            if (fx.grain > 0) { // grain in negative density, on a lattice in um of the film format
                float *qc[3] = {q0, q1, q2}; const float amp[3] = {1.f, 1.f, 1.4f}, gk = fx.grain * .28f, ek = 3.3219f / .6f / 2.4f;
                const float lmin = std::log2(1e-5f), l0 = std::log2(.0007f), dk = .6f * .30103f; // density = .03 + .6 * log10(l / .0007), l = cl^2.4 >= 1e-5
                for (int x = 0; x < w; x++) {
                    float cl[3], nn[3] = {nz[0][x], nz[1][x], nz[2][x]}, sh = nz[3][x];
                    for (int c = 0; c < 3; c++) { nn[c] = (.7f * nn[c] + .3f * sh) * ninv[c]; cl[c] = std::min(std::max(qc[c][x], 0.f), 1.f); }
                    float yl = .2126f * cl[0] + .7152f * cl[1] + .0722f * cl[2], roll = 1 - .7f * smooth(.7f, 1.f, yl);
                    for (int c = 0; c < 3; c++) {
                        float lg = 2.4f * plog2(std::max(cl[c], 1e-9f)), dn = std::min(std::max(.03f + dk * (std::max(lg, lmin) - l0), .03f), 2.2f), sg = gk * amp[c] * std::sqrt(dn) * roll;
                        qc[c][x] = cl[c] * plexp2(sg * nn[c] * ek); // pow(l * exp2(a), 1/2.4) = cl * exp2(a / 2.4)
                    }
                }
            }
            for (int x = 0; x < w; x++) {
                float *dd = d + 4 * (size_t)x; const float *ss = s + 4 * (size_t)x;
                dd[0] = ss[0] + (std::min(std::max(q0[x], 0.f), 1.f) - ss[0]) * amount;
                dd[1] = ss[1] + (std::min(std::max(q1[x], 0.f), 1.f) - ss[1]) * amount;
                dd[2] = ss[2] + (std::min(std::max(q2[x], 0.f), 1.f) - ss[2]) * amount;
                dd[3] = ss[3];
            }
        }
    });
    if (tm) { auto t2 = clk::now(); tm->glowMs = std::chrono::duration<double, std::milli>(t1 - t0).count(); tm->passMs = std::chrono::duration<double, std::milli>(t2 - t1).count(); }
}

} // namespace gh
