// End-to-end check of the Resolve hand-off without Resolve (run by build.sh --test).
//   test_core make <dir>   writes a frame and a grade the way the OFX node does
//   test_core check <dir>  decodes the LUT the app returned with the node's own code and compares it with
//                          the app's live shader on the probe colours (probe.json, written with --autoapply)
#include <cstdio>
#include <ctime>
#include <cstdlib>
#include <fstream>
#include <string>
#include "gheffects.h"
#ifdef GH_METAL
#include "ghmetal.h"
// One frame through the Metal kernels on shared buffers; false when there is no Metal device.
static bool metalRun(const std::vector<float> &rgba, int W, int H, const float *lut, int N, const gh::Fx &f, float seed, std::vector<float> &out, double *gpuMs = nullptr) {
    if (!gh::metalAvailable()) return false;
    size_t bytes = rgba.size() * 4; void *a = gh::metalNewBuffer(bytes), *b = gh::metalNewBuffer(bytes);
    std::memcpy(gh::metalContents(a), rgba.data(), bytes);
    gh::MetalStats st; bool ok = gh::metalRender(nullptr, a, 0, (size_t)W * 16, b, 0, (size_t)W * 16, W, H, lut, N, (uint64_t)(uintptr_t)lut, f, 1.f, seed, &st);
    out.assign(gh::metalContents(b), gh::metalContents(b) + rgba.size());
    if (gpuMs) *gpuMs = st.gpuMs;
    gh::metalRelease(a); gh::metalRelease(b);
    return ok;
}
#endif

static std::string slurp(const std::string &p) { std::ifstream f(p, std::ios::binary); return std::string(std::istreambuf_iterator<char>(f), {}); }

static std::vector<float> numbers(const std::string &json, const std::string &key) {
    std::vector<float> v;
    size_t i = json.find("\"" + key + "\":[");
    if (i == std::string::npos) return v;
    const char *p = json.c_str() + json.find('[', i) + 1;
    while (*p && *p != ']') { char *e; v.push_back(strtof(p, &e)); p = e; while (*p == ',' || *p == ' ') p++; }
    return v;
}

static std::string strField(const std::string &json, const std::string &key) { // "key":"value"
    size_t i = json.find("\"" + key + "\":\"");
    if (i == std::string::npos) return "";
    i += key.size() + 4;
    return json.substr(i, json.find('"', i) - i);
}
static float fromHalf(uint16_t h) {
    int e = (h >> 10) & 31, m = h & 1023;
    float v = e == 0 ? std::ldexp((float)m, -24) : std::ldexp((float)(m | 1024), e - 25);
    return h & 0x8000 ? -v : v;
}

static int fail(const char *m) { fprintf(stderr, "FAIL  %s\n", m); return 1; }

// The node's grain / halation / bloom against what the app renders for the same grade (same frame, seed 7, float readback).
// Reference for the optimised renderFx in gheffects.h: the scalar, table-based pixel pass as it was before the speed-up (PR for issue #10).
namespace ref {
using namespace gh;
inline void upRowRef(const Img &im, const Axis &ax, int y0, int y1, float fy, int w, float *o) { // interleaved, 3 floats per pixel
    const float *r0 = im.d.data() + (size_t)y0 * im.w * 3, *r1 = im.d.data() + (size_t)y1 * im.w * 3;
    for (int x = 0; x < w; x++) { float fx = ax.f[x]; const float *a = r0 + ax.i0[x] * 3, *b = r0 + ax.i1[x] * 3, *c = r1 + ax.i0[x] * 3, *d = r1 + ax.i1[x] * 3;
        for (int k = 0; k < 3; k++) o[x * 3 + k] = (a[k] + (b[k] - a[k]) * fx) * (1 - fy) + (c[k] + (d[k] - c[k]) * fx) * fy; }
}


// One frame: src RGBA float rows (stride in floats, bottom row first), dst the same. lut may be null (identity).
// seed: frame time, so the pattern changes every frame; 0 is a still.
inline void renderFxRef(const float *src, ptrdiff_t sStride, float *dst, ptrdiff_t dStride, int w, int h, const float *lut, int N,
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
        std::vector<float> vgv(fx.vig > 0 ? (size_t)w : 0), nzv(fx.grain > 0 ? (size_t)4 * w : 0), hrow(glow && fx.hal > 0 ? (size_t)w * 3 : 0), brow(glow && fx.bloom > 0 ? (size_t)w * 3 : 0);
        auto mixGlow = [&](float *l, int x) { // energy-preserving: flat areas stay the same
            if (fx.hal > 0) { const float *a = &hrow[x * 3]; for (int c = 0; c < 3; c++) l[c] = (l[c] + halS[c] * a[c]) / (1 + halS[c]); }
            if (fx.bloom > 0) { const float *bl = &brow[x * 3]; for (int c = 0; c < 3; c++) l[c] += (bl[c] - l[c]) * fx.bloom * .15f; }
        };
        float *nz[4] = {nzv.data(), nzv.data() + w, nzv.data() + 2 * (size_t)w, nzv.data() + 3 * (size_t)w};
        for (int y = y0; y < y1; y++) {
            const float *s = src + y * sStride; float *d = dst + y * dStride;
            if (glow) { // glow images sampled at this row, once per row
                float v = (y + .5f) / h;
                if (fx.hal > 0) { float t = v * g.H.h - .5f, fl = std::floor(t); upRowRef(g.H, axH, std::min(std::max((int)fl, 0), g.H.h - 1), std::min(std::max((int)fl + 1, 0), g.H.h - 1), t - fl, w, hrow.data()); }
                if (fx.bloom > 0) { float t = v * g.B.h - .5f, fl = std::floor(t); upRowRef(g.B, axB, std::min(std::max((int)fl, 0), g.B.h - 1), std::min(std::max((int)fl + 1, 0), g.B.h - 1), t - fl, w, brow.data()); }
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
            for (int x = 0; x < w; x++, s += 4, d += 4) {
                float in[3] = {s[0], s[1], s[2]}, o[3];
                if (glow) {
                    float l[3];
                    toLin3(fx, in, l);
                    for (int c = 0; c < 3; c++) l[c] *= k;
                    mixGlow(l, x);
                    for (int c = 0; c < 3; c++) l[c] /= k;
                    float back[3];
                    fromLin3(fx, l, back);
                    in[0] = back[0]; in[1] = back[1]; in[2] = back[2];
                }
                if (lut) applyLutExt(lut, N, in, o, fx.extSlope); else { o[0] = in[0]; o[1] = in[1]; o[2] = in[2]; }
                if (fx.vig > 0) for (int c = 0; c < 3; c++) o[c] *= vgv[x];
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
    (void)tm; if (0) { auto t2 = clk::now(); tm->glowMs = std::chrono::duration<double, std::milli>(t1 - t0).count(); tm->passMs = std::chrono::duration<double, std::milli>(t2 - t1).count(); }
}

} // namespace ref

// Per effect: RMS of node - app, next to the RMS size of the effect itself (app with the effect - app without).
static int effectsCheck(const std::string &dir, const std::string &probe, const std::string &grade, int N, const std::vector<float> &lut) {
    std::string fr = slurp(dir + "/frame.bin");
    std::vector<float> size = numbers(probe, "fxSize"), seed = numbers(probe, "fxSeed");
    if (size.size() != 2 || seed.size() != 1 || fr.size() < 12) return fail("probe.json has no fxRef");
    int W = (int)size[0], H = (int)size[1];
    std::vector<float> rgba((size_t)W * H * 4, 1.f);
    const uint16_t *hp = (const uint16_t *)(fr.data() + 12);
    for (size_t i = 0; i < (size_t)W * H; i++) for (int k = 0; k < 3; k++) rgba[i * 4 + k] = fromHalf(hp[i * 3 + k]);
    gh::Fx all = gh::parseFx(grade);
    if (all.hal <= 0 || all.bloom <= 0 || all.grain <= 0 || all.vig <= 0) return fail("result.json lost the effect params");
    if (all.input >= 1 && !all.dec) return fail("result.json has no camera decode (fxDec)");
    auto ref = [&](const char *n) { std::vector<uint8_t> b = gh::b64decode(strField(probe, n)); std::vector<float> v(b.size() / 2);
        for (size_t i = 0; i < v.size(); i++) v[i] = (b[i * 2] | (b[i * 2 + 1] << 8)) / 65535.f; return v; };
    auto rms = [&](const std::vector<float> &a, const std::vector<float> &b) { double s = 0; for (size_t i = 0; i < a.size(); i++) s += (a[i] - b[i]) * (a[i] - b[i]); return std::sqrt(s / a.size()); };
    std::vector<float> base = ref("base");
    struct Cfg { const char *name; bool hal, bloom, grain, vig; double tol; } cfgs[] = {
        {"base", 0, 0, 0, 0, 8e-4}, {"hal", 1, 0, 0, 0, 1e-3}, {"bloom", 0, 1, 0, 0, 1e-3}, {"grain", 0, 0, 1, 0, 2e-3}, {"vig", 0, 0, 0, 1, 1e-3}, {"all", 1, 1, 1, 1, 3e-3}};
    int bad = 0;
    for (const Cfg &c : cfgs) {
        gh::Fx f = all;
        if (!c.hal) f.hal = 0;
        if (!c.bloom) f.bloom = 0;
        if (!c.grain) f.grain = 0;
        if (!c.vig) f.vig = 0;
        std::vector<float> out(rgba.size()), rgb((size_t)W * H * 3), r = ref(c.name);
        if (r.size() != rgb.size()) return fail("fxRef size");
        gh::Timing tm;
        gh::renderFx(rgba.data(), (ptrdiff_t)W * 4, out.data(), (ptrdiff_t)W * 4, W, H, lut.data(), N, f, 1.f, seed[0], &tm);
        for (size_t i = 0; i < (size_t)W * H; i++) for (int k = 0; k < 3; k++) rgb[i * 3 + k] = out[i * 4 + k];
        double d = rms(rgb, r), size_ = rms(r, base);
#ifdef GH_METAL
        { // the Metal kernels must give what the CPU path gives (float GPU maths: 1e-4)
            std::vector<float> om;
            if (!metalRun(rgba, W, H, lut.data(), N, f, seed[0], om)) printf("skip  Metal vs CPU (input %d) %-5s: no Metal device\n", all.input, c.name);
            else {
                double mx = 0, sum = 0; for (size_t i = 0; i < om.size(); i++) { double dd = std::fabs(om[i] - out[i]); mx = std::max(mx, dd); sum += dd; }
                bool same = mx <= 1e-4; bad += !same;
                printf("%s  Metal = CPU path (input %d) %-5s: max |diff| %.2e, mean %.2e (limit 1e-04)\n", same ? "ok  " : "FAIL", all.input, c.name, mx, sum / om.size());
            }
        }
#endif
        { // the optimised pass must give what the scalar reference gives (issue #10): max abs difference per effect set, both Rec.709 and camera input
            std::vector<float> o2(rgba.size()); ref::renderFxRef(rgba.data(), (ptrdiff_t)W * 4, o2.data(), (ptrdiff_t)W * 4, W, H, lut.data(), N, f, 1.f, seed[0]);
            double mx = 0; for (size_t i = 0; i < out.size(); i++) mx = std::max(mx, (double)std::fabs(out[i] - o2[i]));
            bool same = mx <= 1e-5; bad += !same;
            printf("%s  optimised pass = scalar reference (input %d) %-5s: max |diff| %.2e (limit 1e-05)\n", same ? "ok  " : "FAIL", all.input, c.name, mx);
        }
        bool ok = d < c.tol && (!strcmp(c.name, "base") || size_ > 2e-3); // an effect too faint to see would pass anything
        bad += !ok;
        printf("%s  film effects (input %d) %-5s: node vs app RMS %.2e (limit %.0e), effect size %.2e\n", ok ? "ok  " : "FAIL", all.input, c.name, d, c.tol, size_);
        if (!strcmp(c.name, "all") || !strcmp(c.name, "hal") || !strcmp(c.name, "bloom")) { // LUT continuation past 1.0: slope scale vs the app
            printf("      %s, RMS vs app when the LUT continues past 1.0 with slope x:", c.name);
            for (float a : {0.f, .5f, 1.f}) {
                gh::Fx fc = f; fc.extSlope = a;
                gh::renderFx(rgba.data(), (ptrdiff_t)W * 4, out.data(), (ptrdiff_t)W * 4, W, H, lut.data(), N, fc, 1.f, seed[0]);
                for (size_t i = 0; i < (size_t)W * H; i++) for (int k = 0; k < 3; k++) rgb[i * 3 + k] = out[i * 4 + k];
                printf("  %.1f -> %.2e", a, rms(rgb, r));
            }
            printf("\n");
        }
    }
    // Animates: another frame time gives another grain pattern of the same strength.
    std::vector<float> o7(rgba.size()), o8(rgba.size());
    gh::Fx g = all; g.hal = g.bloom = 0;
    gh::renderFx(rgba.data(), (ptrdiff_t)W * 4, o7.data(), (ptrdiff_t)W * 4, W, H, lut.data(), N, g, 1.f, 7);
    gh::renderFx(rgba.data(), (ptrdiff_t)W * 4, o8.data(), (ptrdiff_t)W * 4, W, H, lut.data(), N, g, 1.f, 8);
    double dd = 0; for (size_t i = 0; i < o7.size(); i++) dd += (o7[i] - o8[i]) * (o7[i] - o8[i]);
    dd = std::sqrt(dd / o7.size());
    bool anim = dd > 5e-3;
    bad += !anim;
    printf("%s  film grain animates: RMS between frame 7 and 8 %.2e\n", anim ? "ok  " : "FAIL", dd);
    // Resolution independent: the same picture at twice the pixels gets the same halation and bloom (compared at the small size).
    {
        gh::Fx f = all; f.grain = 0;
        int W2 = W * 2, H2 = H * 2;
        std::vector<float> big((size_t)W2 * H2 * 4, 1.f), bo(big.size()), so(rgba.size());
        for (int y = 0; y < H2; y++) for (int x = 0; x < W2; x++) for (int k = 0; k < 3; k++) big[((size_t)y * W2 + x) * 4 + k] = rgba[((size_t)(y / 2) * W + x / 2) * 4 + k];
        gh::renderFx(big.data(), (ptrdiff_t)W2 * 4, bo.data(), (ptrdiff_t)W2 * 4, W2, H2, lut.data(), N, f, 1.f, 0);
        gh::renderFx(rgba.data(), (ptrdiff_t)W * 4, so.data(), (ptrdiff_t)W * 4, W, H, lut.data(), N, f, 1.f, 0);
        double s2 = 0, fxs = 0;
        for (int y = 0; y < H; y++) for (int x = 0; x < W; x++) for (int k = 0; k < 3; k++) {
            float m = 0; for (int j = 0; j < 4; j++) m += bo[((size_t)(2 * y + j / 2) * W2 + 2 * x + j % 2) * 4 + k] * .25f;
            float a = so[((size_t)y * W + x) * 4 + k], b = base[((size_t)y * W + x) * 3 + k];
            s2 += (m - a) * (m - a); fxs += (a - b) * (a - b); }
        s2 = std::sqrt(s2 / (W * H * 3)); fxs = std::sqrt(fxs / (W * H * 3));
        bool ri = s2 < .03 * fxs && fxs > 5e-3; // nearest-neighbour upsampling of the test picture costs part of it
        bad += !ri;
        printf("%s  film halation + bloom resolution independent: 1x vs 2x RMS %.2e (effect size %.2e)\n", ri ? "ok  " : "FAIL", s2, fxs);
    }
    return bad ? 1 : 0;
}

// ms per frame at 1080p and UHD (all effects on, 65^3 identity LUT); not run by build.sh: ./test_core bench x
#ifdef GH_METAL
// "Open full editor" on the Metal path reads the frame back from the GPU: it must equal what the CPU path grabs (padded rows, scaled down).
static int handoffCheck() {
    if (!gh::metalAvailable()) { printf("skip  Metal hand-off frame: no Metal device\n"); return 0; }
    int bad = 0;
    for (auto [W, H, maxW] : {std::tuple{256, 144, 2048}, std::tuple{301, 97, 100}}) {
        size_t rowB = ((size_t)W * 16 + 63) / 64 * 64 + 64; // padded rows, as a host may give
        void *buf = gh::metalNewBuffer(rowB * H); float *g = gh::metalContents(buf);
        for (size_t i = 0; i < rowB * H / 4; i++) g[i] = std::fmod(i * .37f, 1.7f) - .3f;
        auto cpuRow = [&](int y) { return (const float *)((const char *)g + y * rowB); };
        gh::Frame a = gh::grabFrame(W, H, maxW, cpuRow), b;
        std::vector<float> px;
        if (gh::metalReadback(nullptr, buf, rowB, W, H, px)) b = gh::grabFrame(W, H, maxW, [&](int y) { return px.data() + (size_t)y * W * 4; });
        bool same = a.w > 0 && a.w == b.w && a.h == b.h && a.rgb == b.rgb; bad += !same;
        printf("%s  Metal hand-off frame = CPU hand-off frame (%dx%d -> %dx%d, rows padded to %zu bytes)\n", same ? "ok  " : "FAIL", W, H, a.w, a.h, rowB);
        gh::metalRelease(buf);
    }
    return bad;
}
#endif

static int bench() {
    const int N = 65;
    std::vector<float> lut((size_t)N * N * N * 3);
    for (int b = 0, i = 0; b < N; b++) for (int g = 0; g < N; g++) for (int r = 0; r < N; r++, i += 3) { lut[i] = r / 64.f; lut[i + 1] = g / 64.f; lut[i + 2] = b / 64.f; }
    for (auto [W, H] : {std::pair{1920, 1080}, std::pair{3840, 2160}}) {
        std::vector<float> src((size_t)W * H * 4, 1.f), dst(src.size());
        for (size_t i = 0; i < (size_t)W * H; i++) { float v = .1f + .8f * (i % W) / W; src[i * 4] = v; src[i * 4 + 1] = v * .8f; src[i * 4 + 2] = v * .6f; }
        for (int i = 0; i < 40; i++) src[(size_t)(H / 3) * W * 4 + (size_t)i * 97 * 4] = 1.f;
        gh::Fx logAll{1, 0, 0, .6f, .6f, .6f, 1, .6f}; // generic-log decode table as a stand-in for a camera curve
        { auto d = std::make_shared<gh::Dec>(); std::vector<float> t(1024); for (int i = 0; i < 1024; i++) t[i] = .18f * std::exp2((i / 1023.f - .41f) * 16.f);
          d->build(t, {1, 0, 0, 0, 1, 0, 0, 0, 1}); logAll.dec = d; }
        struct { const char *n; gh::Fx fx; } runs[] = {{"lut only", {}}, {"grain", {0, 0, 0, 0, 0, .6f, 1}}, {"halation+bloom", {0, 0, 0, .6f, .6f, 0, 1}}, {"vignette", {0, 0, 0, 0, 0, 0, 1, .6f}}, {"all", {0, 0, 0, .6f, .6f, .6f, 1, .6f}}, {"all, camera log", logAll}};
        for (auto &r : runs) {
            gh::Timing tm; double best = 1e9, cpu = 1e9;
            for (int k = 0; k < 3; k++) { auto t0 = std::chrono::steady_clock::now(); std::clock_t c0 = std::clock(); gh::renderFx(src.data(), (ptrdiff_t)W * 4, dst.data(), (ptrdiff_t)W * 4, W, H, lut.data(), N, r.fx, 1.f, (float)k, &tm);
                best = std::min(best, std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count());
                cpu = std::min(cpu, 1000.0 * (std::clock() - c0) / CLOCKS_PER_SEC); }
            printf("%dx%d %-16s %7.1f ms/frame  cpu %6.0f ms  (glow build %.1f, pixel pass %.1f)  threads %u\n", W, H, r.n, best, cpu, tm.glowMs, tm.passMs, std::thread::hardware_concurrency());
#ifdef GH_METAL
            { std::vector<float> om; double g = 1e9, wall = 1e9; for (int k = 0; k < 5; k++) { double gm = 0; auto t0 = std::chrono::steady_clock::now();
                  if (!metalRun(src, W, H, lut.data(), N, r.fx, 1, om, &gm)) { g = -1; break; }
                  wall = std::min(wall, std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count()); g = std::min(g, gm); }
              if (g >= 0) printf("%dx%d %-16s Metal GPU %6.2f ms  (wall with buffer copies %.1f ms)\n", W, H, r.n, g, wall); }
#endif
        }
    }
    return 0;
}

int main(int argc, char **argv) {
    if (argc != 3 && argc != 4) return fail("usage: test_core make|check|bench <dir> [input]");
    std::string mode = argv[1], dir = argv[2];
    if (mode == "bench") return bench();
    if (mode == "make") {
        // 256x144 frame, bottom row first: warm bright top half, dark blue bottom half, so a flip is visible.
        // Two bright squares in the dark half give halation and bloom something to spread.
        const int W = 256, H = 144;
        std::vector<uint16_t> px;
        for (int y = 0; y < H; y++)
            for (int x = 0; x < W; x++) {
                bool top = y >= H / 2;
                float r = top ? .55f + .2f * x / W : .15f, g = top ? .45f : .2f, b = top ? .35f : .35f + .1f * x / W;
                if (top && x >= 100 && x < 124 && y >= 96 && y < 120) r = g = b = .96f; // near clip: glow lifts it past 1.0 at the LUT input
                if (!top && (std::abs(x - 40) < 4 || std::abs(x - 200) < 4) && std::abs(y - 36) < 4) r = g = b = 1.f;
                for (float c : {r, g, b}) px.push_back(gh::toHalf(c));
            }
        std::ofstream f(dir + "/frame.bin", std::ios::binary);
        int32_t hdr[2] = {W, H};
        f.write("GHF1", 4).write((const char *)hdr, 8).write((const char *)px.data(), px.size() * 2);
        std::ofstream(dir + "/grade.json") << R"({"app":"grainhouse","version":1,"S":{"input":)" + std::string(argc == 4 ? argv[3] : "0") + R"(,"tone":)" + std::string(argc == 4 && argv[3][0] != '0' ? "1" : "0") + R"(,"look":1,"lookAmt":0.5,"sat":1.1,"lutMix":0.8},)"
                                              R"("pts":[],"C":{},"lut":{"lib":"warm/eh-golden-hour.cube","name":"Golden Hour"}})";
        return f ? 0 : fail("cannot write frame");
    }
    // Unit checks of the shared code first.
    if (gh::toHalf(1.f) != 0x3c00 || gh::toHalf(.5f) != 0x3800 || gh::toHalf(-2.f) != 0xc000 || gh::toHalf(65504.f) != 0x7bff)
        return fail("half conversion");
    if (gh::b64decode("R0hMMQ==") != std::vector<uint8_t>{'G', 'H', 'L', '1'}) return fail("base64");
    int N; std::vector<float> lut;
    if (!gh::decodeLut(slurp(dir + "/result.lut"), N, lut)) return fail("result.lut does not decode");
    std::string probe = slurp(dir + "/probe.json"), grade = slurp(dir + "/result.json");
    std::vector<float> c = numbers(probe, "colors"), e = numbers(probe, "expected");
    if (c.empty() || c.size() / 4 * 3 != e.size()) return fail("probe.json");
    if (grade.find("eh-golden-hour") == std::string::npos) return fail("grade lost its LUT");
    // Orientation: the app reports what it shows near the top and near the bottom. The frame above is bright on top.
    std::vector<float> v = numbers(probe, "view");
    if (v.size() != 6) return fail("probe.json has no view");
    if (v[0] + v[1] + v[2] < v[3] + v[4] + v[5] + .3f) return fail("the app shows the frame upside down");
    printf("ok    Resolve frame orientation: top %.2f %.2f %.2f, bottom %.2f %.2f %.2f\n", v[0], v[1], v[2], v[3], v[4], v[5]);
    double mx = 0, sum = 0;
    for (size_t i = 0; i < e.size() / 3; i++) {
        float o[3];
        gh::applyLut(lut.data(), N, &c[i * 4], o);
        for (int k = 0; k < 3; k++) { double d = std::abs(o[k] - e[i * 3 + k]); mx = std::max(mx, d); sum += d; }
    }
    double mean = sum / e.size();
    printf("%s  Resolve hand-off: %d^3 LUT, %zu probe colours, mean error %.2e, max %.2e\n", mean < 5e-3 ? "ok  " : "FAIL", N, e.size() / 3, mean, mx);
    int hand = 0;
#ifdef GH_METAL
    hand = handoffCheck();
#endif
    return (mean < 5e-3 ? 0 : 1) | effectsCheck(dir, probe, grade, N, lut) | hand;
}
