// Metal compute kernels for Grainhouse's film effects. See ghmetal.h. The kernels follow renderFx / buildGlow in gheffects.h
// line by line (same constants), so the CPU path stays the reference: test_core compares the two.
#import <Metal/Metal.h>
#import <Foundation/Foundation.h>
#include <mutex>
#include "ghmetal.h"

// Parameters shared with the kernels: scalars only, same order in both declarations.
#define GH_PARAMS \
    "int w, h, N, useLut, rec709, hasHal, hasBloom, hasGrain, hasVig, glow, passthru, decN, srcRow, dstRow, Hw, Hh, Bw, Bh;\n" \
    "float amount, k, hal, bloom, grain, vig, extSlope, sdx, sdy, gPx0, gPx1, gPx2, ninv0, ninv1, ninv2, asp;\n" \
    "float mat[9], mi[9];\n"
struct KP { int w, h, N, useLut, rec709, hasHal, hasBloom, hasGrain, hasVig, glow, passthru, decN, srcRow, dstRow, Hw, Hh, Bw, Bh;
            float amount, k, hal, bloom, grain, vig, extSlope, sdx, sdy, gPx0, gPx1, gPx2, ninv0, ninv1, ninv2, asp;
            float mat[9], mi[9]; };
struct BP { int n, alongX, w, h; int di[25]; float wa[25], wb[25]; };

static NSString *kernelSource() {
    return [NSString stringWithFormat:@R"MSL(
#include <metal_stdlib>
using namespace metal;
struct P { %s };
struct BP { int n, alongX, w, h; int di[25]; float wa[25], wb[25]; };
inline float sm(float a, float b, float x) { float t = clamp((x - a) / (b - a), 0.f, 1.f); return t * t * (3.f - 2.f * t); }
inline float decodeT(device const float *t, int n, float c) { float f = clamp(c, 0.f, 1.f) * (n - 1); int i = min((int)f, n - 2); return t[i] + (t[i + 1] - t[i]) * (f - i); }
inline float3 toLin3(constant P &p, device const float *dt, float3 c) {
    if (p.rec709) return select(float3(0.f), pow(max(c, 1e-30f), 2.4f), c > 0.f);
    float3 x = float3(decodeT(dt, p.decN, c.x), decodeT(dt, p.decN, c.y), decodeT(dt, p.decN, c.z));
    return float3(p.mat[0] * x.x + p.mat[1] * x.y + p.mat[2] * x.z, p.mat[3] * x.x + p.mat[4] * x.y + p.mat[5] * x.z, p.mat[6] * x.x + p.mat[7] * x.y + p.mat[8] * x.z);
}
inline float encodeT(constant P &p, device const float *dt, device const float *inv, float x) {
    if (x <= dt[0]) return 0.f;
    float f = (log2(x) + 24.f) * (4095.f / 32.f);
    if (f >= 4095.f) return 1.f;
    f = max(f, 0.f); int i = (int)f;
    return inv[i] + (inv[i + 1] - inv[i]) * (f - i);
}
inline float3 fromLin3(constant P &p, device const float *dt, device const float *inv, float3 l) {
    if (p.rec709) return select(float3(0.f), pow(max(l, 1e-30f), 1.f / 2.4f), l > 0.f);
    return float3(encodeT(p, dt, inv, p.mi[0] * l.x + p.mi[1] * l.y + p.mi[2] * l.z), encodeT(p, dt, inv, p.mi[3] * l.x + p.mi[4] * l.y + p.mi[5] * l.z),
                  encodeT(p, dt, inv, p.mi[6] * l.x + p.mi[7] * l.y + p.mi[8] * l.z));
}
// GL_LINEAR with clamp to edge on a float4 image, uv in 0..1
inline float3 bilin(device const float4 *im, int rowF4, int w, int h, float u, float v) {
    float x = u * w - .5f, y = v * h - .5f, fx0 = floor(x), fy0 = floor(y), fx = x - fx0, fy = y - fy0;
    int x0 = (int)fx0, y0 = (int)fy0, x1 = clamp(x0 + 1, 0, w - 1), y1 = clamp(y0 + 1, 0, h - 1);
    x0 = clamp(x0, 0, w - 1); y0 = clamp(y0, 0, h - 1);
    float3 a = im[y0 * rowF4 + x0].xyz, b = im[y0 * rowF4 + x1].xyz, c = im[y1 * rowF4 + x0].xyz, d = im[y1 * rowF4 + x1].xyz;
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
}
// the reduced frame in scene linear, with exposure, at <= 540 rows
kernel void k_down(device const float4 *src [[buffer(0)]], device float4 *E [[buffer(1)]], constant P &p [[buffer(2)]], constant int2 &ed [[buffer(3)]],
                   device const float *dt [[buffer(4)]], uint2 g [[thread_position_in_grid]]) {
    int ww = ed.x, hh = ed.y; if ((int)g.x >= ww || (int)g.y >= hh) return;
    float3 s = 0;
    for (int i = 0; i < 4; i++) {
        float3 t = bilin(src, p.srcRow / 4, p.w, p.h, (g.x + .5f + ((i & 1) * 2 - 1) * .25f) / ww, (g.y + .5f + ((i >> 1) * 2 - 1) * .25f) / hh);
        float3 l = toLin3(p, dt, t) * p.k;
        float m = max(l.x, max(l.y, l.z)), r = p.rec709 ? 1.f + 2.f * sm(.85f, 1.f, m) : 1.f; // clipped display white: rebuild ~1.6 EV of highlight
        s += l * r;
    }
    E[g.y * ww + g.x] = float4(min(s * .25f, 64.f), 0.f);
}
kernel void k_blur(device const float4 *in [[buffer(0)]], device float4 *out [[buffer(1)]], constant BP &b [[buffer(2)]], uint2 g [[thread_position_in_grid]]) {
    int x = g.x, y = g.y; if (x >= b.w || y >= b.h) return;
    float3 acc = 0;
    for (int t = 0; t < 25; t++) {
        int a = b.alongX ? clamp(x + b.di[t], 0, b.w - 1) : x, bb = b.alongX ? clamp(x + b.di[t] + 1, 0, b.w - 1) : x;
        int c = b.alongX ? y : clamp(y + b.di[t], 0, b.h - 1), d = b.alongX ? y : clamp(y + b.di[t] + 1, 0, b.h - 1);
        acc += b.wa[t] * in[c * b.w + a].xyz + b.wb[t] * in[d * b.w + bb].xyz;
    }
    out[y * b.w + x] = float4(acc, 0.f);
}
kernel void k_halmix(device const float4 *h1 [[buffer(0)]], device const float4 *h2 [[buffer(1)]], device const float4 *h3 [[buffer(2)]], device float4 *H [[buffer(3)]],
                     constant int &n [[buffer(4)]], uint i [[thread_position_in_grid]]) {
    if ((int)i < n) H[i] = (h1[i] + .5f * h2[i] + .25f * h3[i]) / 1.75f;
}
kernel void k_box2(device const float4 *in [[buffer(0)]], device float4 *out [[buffer(1)]], constant int4 &d [[buffer(2)]], uint2 g [[thread_position_in_grid]]) { // d: in w, h, out w, h
    int x = g.x, y = g.y; if (x >= d.z || y >= d.w) return;
    int x1 = min(2 * x + 1, d.x - 1), y1 = min(2 * y + 1, d.y - 1);
    out[y * d.z + x] = .25f * (in[2 * y * d.x + 2 * x] + in[2 * y * d.x + x1] + in[y1 * d.x + 2 * x] + in[y1 * d.x + x1]);
}
inline int lix(int3 i, int N, int dr, int dg, int db) { return (((i.z + db) * N + (i.y + dg)) * N + (i.x + dr)) * 3; }
inline float3 ld(device const float *l, int ix) { return float3(l[ix], l[ix + 1], l[ix + 2]); }
inline float3 applyLut(device const float *l, int N, float3 in) { // tetrahedral, as applyLut in ghcore.h
    float3 v = select(clamp(in, 0.f, 1.f) * (N - 1), float3(0.f), in != in);
    int3 i0 = min(int3(v), int3(N - 2)); float3 q = v - float3(i0);
    float r = q.x, g = q.y, b = q.z, w0, w1, w2, w3; int ia, ic;
    if (r > g) {
        if (g > b)      { ia = lix(i0, N, 1, 0, 0); ic = lix(i0, N, 1, 1, 0); w0 = 1 - r; w1 = r - g; w2 = g - b; w3 = b; }
        else if (r > b) { ia = lix(i0, N, 1, 0, 0); ic = lix(i0, N, 1, 0, 1); w0 = 1 - r; w1 = r - b; w2 = b - g; w3 = g; }
        else            { ia = lix(i0, N, 0, 0, 1); ic = lix(i0, N, 1, 0, 1); w0 = 1 - b; w1 = b - r; w2 = r - g; w3 = g; }
    } else {
        if (b > g)      { ia = lix(i0, N, 0, 0, 1); ic = lix(i0, N, 0, 1, 1); w0 = 1 - b; w1 = b - g; w2 = g - r; w3 = r; }
        else if (b > r) { ia = lix(i0, N, 0, 1, 0); ic = lix(i0, N, 0, 1, 1); w0 = 1 - g; w1 = g - b; w2 = b - r; w3 = r; }
        else            { ia = lix(i0, N, 0, 1, 0); ic = lix(i0, N, 1, 1, 0); w0 = 1 - g; w1 = g - r; w2 = r - b; w3 = b; }
    }
    return w0 * ld(l, lix(i0, N, 0, 0, 0)) + w1 * ld(l, ia) + w2 * ld(l, ic) + w3 * ld(l, lix(i0, N, 1, 1, 1));
}
inline float3 applyLutExt(device const float *l, int N, float3 in, float slope) { // continues the LUT past 1.0 along the last cell's slope
    float3 o = applyLut(l, N, in);
    if (!(in.x > 1.f || in.y > 1.f || in.z > 1.f)) return o;
    float h = 1.f / (N - 1); float3 c = min(in, 1.f), add = 0;
    for (int k = 0; k < 3; k++) {
        float ik = in[k]; if (!(ik > 1.f)) continue;
        float3 a = c; a[k] = 1.f - h;
        add += (o - applyLut(l, N, a)) / h * (ik - 1.f) * slope;
    }
    return o + add;
}
inline float fr(float x) { return x - floor(x); }
inline float vhash(float px, float py) {
    float a = fr(px * .1031f), b = fr(py * .1031f), c = a;
    float d = a * (b + 33.33f) + b * (c + 33.33f) + c * (a + 33.33f);
    a += d; b += d; c += d;
    return fr((a + b) * c);
}
inline float vnoise(float px, float py) {
    float ix = floor(px), iy = floor(py), fx = px - ix, fy = py - iy;
    fx = fx * fx * (3.f - 2.f * fx); fy = fy * fy * (3.f - 2.f * fy);
    float a = vhash(ix, iy), b = vhash(ix + 1, iy), c = vhash(ix, iy + 1), d = vhash(ix + 1, iy + 1);
    return (a + (b - a) * fx) + ((c + (d - c) * fx) - (a + (b - a) * fx)) * fy - .5f;
}
inline float grainN(float px, float py) { return vnoise(px, py) + .5f * vnoise(px * 1.97f + 41.7f, py * 1.97f + 13.1f); }
inline float3 upsample(device const float4 *im, int iw, int ih, int x, int y, int w, int h) { // bilinear, the same taps as upRow
    float tx = (x + .5f) / w * iw - .5f, flx = floor(tx), fx = tx - flx, ty = (y + .5f) / h * ih - .5f, fly = floor(ty), fy = ty - fly;
    int x0 = clamp((int)flx, 0, iw - 1), x1 = clamp((int)flx + 1, 0, iw - 1), y0 = clamp((int)fly, 0, ih - 1), y1 = clamp((int)fly + 1, 0, ih - 1);
    float3 a = im[y0 * iw + x0].xyz, b = im[y0 * iw + x1].xyz, c = im[y1 * iw + x0].xyz, d = im[y1 * iw + x1].xyz;
    return (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy;
}
kernel void k_main(device const float4 *src [[buffer(0)]], device float4 *dst [[buffer(1)]], constant P &p [[buffer(2)]], device const float *lut [[buffer(3)]],
                   device const float *dt [[buffer(4)]], device const float *inv [[buffer(5)]], device const float4 *Himg [[buffer(6)]], device const float4 *Bimg [[buffer(7)]],
                   uint2 g [[thread_position_in_grid]]) {
    int x = g.x, y = g.y; if (x >= p.w || y >= p.h) return;
    float4 s = src[y * (p.srcRow / 4) + x];
    if (p.passthru) { dst[y * (p.dstRow / 4) + x] = s; return; }
    float3 c = s.xyz;
    if (p.glow) { // halation and bloom in scene linear light
        float3 l = toLin3(p, dt, c) * p.k;
        if (p.hasHal) { float3 hs = float3(.2f, .06f, 0.f) * p.hal; l = (l + hs * upsample(Himg, p.Hw, p.Hh, x, y, p.w, p.h)) / (1.f + hs); }
        if (p.hasBloom) l += (upsample(Bimg, p.Bw, p.Bh, x, y, p.w, p.h) - l) * (p.bloom * .15f);
        c = fromLin3(p, dt, inv, l / p.k);
    }
    float3 q = p.useLut ? applyLutExt(lut, p.N, c, p.extSlope) : c;
    if (p.hasVig) {
        float qy = (y + .5f) / p.h - .5f, qx = ((x + .5f) / p.w - .5f) * p.asp;
        q *= 1.f + (sm(1.1f, .25f, sqrt(qx * qx + qy * qy)) - 1.f) * p.vig;
    }
    if (p.hasGrain) { // grain in negative density, on a lattice in um of the film format
        float px = x + .5f, py = y + .5f;
        float n0 = grainN(px / p.gPx0 + p.sdx, py / p.gPx0 + p.sdy), n1 = grainN(px / p.gPx1 + p.sdx + 311.7f, py / p.gPx1 + p.sdy + 71.3f);
        float n2 = grainN(px / p.gPx2 + p.sdx + 57.1f, py / p.gPx2 + p.sdy + 577.3f), sh = grainN(px / p.gPx1 + p.sdx + 901.3f, py / p.gPx1 + p.sdy + 13.7f);
        float3 nn = (.7f * float3(n0, n1, n2) + .3f * sh) * float3(p.ninv0, p.ninv1, p.ninv2);
        float3 cl = clamp(q, 0.f, 1.f);
        float yl = .2126f * cl.x + .7152f * cl.y + .0722f * cl.z, roll = 1.f - .7f * sm(.7f, 1.f, yl);
        const float gk = p.grain * .28f, ek = 3.3219f / .6f / 2.4f, lmin = log2(1e-5f), l0 = log2(.0007f), dk = .6f * .30103f;
        float3 amp = float3(1.f, 1.f, 1.4f);
        for (int k = 0; k < 3; k++) {
            float lg = 2.4f * log2(max(cl[k], 1e-9f)), dn = clamp(.03f + dk * (max(lg, lmin) - l0), .03f, 2.2f), sg = gk * amp[k] * sqrt(dn) * roll;
            q[k] = cl[k] * exp2(sg * nn[k] * ek);
        }
    }
    float3 o = s.xyz + (clamp(q, 0.f, 1.f) - s.xyz) * p.amount;
    dst[y * (p.dstRow / 4) + x] = float4(o, s.w);
}
)MSL", GH_PARAMS];
}

namespace {
struct Dev {
    id<MTLDevice> dev; id<MTLLibrary> lib; id<MTLComputePipelineState> down, blur, halmix, box2, main;
    std::mutex m; uint64_t lutId = 0; int lutN = 0; id<MTLBuffer> lutBuf;
};
Dev *dev() {
    static Dev *d = [] {
        @autoreleasepool {
            id<MTLDevice> md = MTLCreateSystemDefaultDevice(); if (!md) return (Dev *)nullptr;
            MTLCompileOptions *o = [MTLCompileOptions new];
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
            o.fastMathEnabled = NO; // the grain lattice hash is a chain of fract(): fast-math reordering would change the pattern
#pragma clang diagnostic pop
            NSError *err = nil; id<MTLLibrary> lib = [md newLibraryWithSource:kernelSource() options:o error:&err];
            if (!lib) { fprintf(stderr, "Grainhouse Metal: %s\n", err.localizedDescription.UTF8String); return (Dev *)nullptr; }
            Dev *r = new Dev; r->dev = md; r->lib = lib;
            auto pso = [&](const char *n) { id<MTLFunction> f = [lib newFunctionWithName:[NSString stringWithUTF8String:n]]; return f ? [md newComputePipelineStateWithFunction:f error:&err] : nil; };
            r->down = pso("k_down"); r->blur = pso("k_blur"); r->halmix = pso("k_halmix"); r->box2 = pso("k_box2"); r->main = pso("k_main");
            if (!r->down || !r->blur || !r->halmix || !r->box2 || !r->main) { fprintf(stderr, "Grainhouse Metal: pipeline failed\n"); delete r; return (Dev *)nullptr; }
            return r;
        }
    }();
    return d;
}
BP blurParams(int w, int h, float sigma, bool alongX) { // as blurAxis: tap spacing in texels, integer shift + fraction
    BP b{}; b.w = w; b.h = h; b.alongX = alongX; b.n = alongX ? w : h;
    const auto &wt = gh::gaussW(); float st = sigma / 4 * b.n;
    for (int i = -12; i <= 12; i++) { float f = i * st, f0 = std::floor(f), fr = f - f0; b.di[i + 12] = (int)f0; b.wa[i + 12] = wt[i + 12] * (1 - fr); b.wb[i + 12] = wt[i + 12] * fr; }
    return b;
}
}

namespace gh {
bool metalReadback(void *cqv, void *bv, size_t rowBytes, int w, int h, std::vector<float> &out) {
    Dev *D = dev(); if (!D || w <= 0 || h <= 0 || rowBytes < (size_t)w * 16) return false;
    @autoreleasepool {
        id<MTLBuffer> b = (__bridge id<MTLBuffer>)bv;
        id<MTLCommandQueue> cq = cqv ? (__bridge id<MTLCommandQueue>)cqv : [D->dev newCommandQueue];
        size_t bytes = rowBytes * h; id<MTLBuffer> t = [D->dev newBufferWithLength:bytes options:MTLResourceStorageModeShared];
        id<MTLCommandBuffer> cb = [cq commandBuffer]; id<MTLBlitCommandEncoder> e = [cb blitCommandEncoder];
        [e copyFromBuffer:b sourceOffset:0 toBuffer:t destinationOffset:0 size:bytes]; [e endEncoding]; [cb commit]; [cb waitUntilCompleted];
        if (cb.status != MTLCommandBufferStatusCompleted) return false;
        out.resize((size_t)w * h * 4); const char *s = (const char *)t.contents;
        for (int y = 0; y < h; y++) std::memcpy(&out[(size_t)y * w * 4], s + y * rowBytes, (size_t)w * 16);
    }
    return true;
}
bool metalAvailable() { return dev() != nullptr; }
void *metalNewBuffer(size_t bytes) { Dev *d = dev(); if (!d) return nullptr; return (void *)CFBridgingRetain([d->dev newBufferWithLength:bytes options:MTLResourceStorageModeShared]); }
float *metalContents(void *b) { return (float *)((__bridge id<MTLBuffer>)b).contents; }
void metalRelease(void *b) { if (b) CFBridgingRelease(b); }

bool metalRender(void *cqv, void *sv, size_t sOff, size_t sRow, void *dv, size_t dOff, size_t dRow, int w, int h, const float *lut, int N, uint64_t lutId,
                 const Fx &fx, float amount, float seed, MetalStats *st) {
    Dev *D = dev(); if (!D || w <= 0 || h <= 0 || sRow % 16 || dRow % 16 || sRow < (size_t)w * 16 || dRow < (size_t)w * 16) return false;
    @autoreleasepool {
        id<MTLBuffer> sb = (__bridge id<MTLBuffer>)sv, db = (__bridge id<MTLBuffer>)dv;
        id<MTLCommandQueue> cq = cqv ? (__bridge id<MTLCommandQueue>)cqv : [D->dev newCommandQueue];
        KP p{}; p.w = w; p.h = h; p.srcRow = (int)(sRow / 4); p.dstRow = (int)(dRow / 4); p.amount = amount;
        p.passthru = !lut; p.useLut = lut != nullptr; p.N = N;
        id<MTLBuffer> lb = nil;
        if (lut) {
            std::lock_guard<std::mutex> l(D->m);
            if (!D->lutBuf || D->lutId != lutId || D->lutN != N) {
                D->lutBuf = [D->dev newBufferWithBytes:lut length:(size_t)N * N * N * 3 * 4 options:MTLResourceStorageModeShared]; D->lutId = lutId; D->lutN = N; }
            lb = D->lutBuf;
        }
        const bool glow = lut && fx.glow();
        p.rec709 = fx.input == 0 || !fx.dec; p.glow = glow; p.hasHal = glow && fx.hal > 0; p.hasBloom = glow && fx.bloom > 0;
        p.hasGrain = lut && fx.grain > 0; p.hasVig = lut && fx.vig > 0;
        p.k = std::exp2(fx.exp); p.hal = fx.hal; p.bloom = fx.bloom; p.grain = fx.grain; p.vig = fx.vig; p.extSlope = fx.extSlope; p.asp = (float)w / h;
        float um = kGateMM[fx.fmt] * 1000.f / w, gp[3] = {std::max(13 * fx.grainSize / um, .05f), std::max(13 * fx.grainSize / um, .05f), std::max(26 * fx.grainSize / um, .05f)};
        auto fr = [](float x) { return x - std::floor(x); };
        p.sdx = fr(seed * .1234f) * 997.f; p.sdy = fr(seed * .4321f) * 661.f;
        p.gPx0 = gp[0]; p.gPx1 = gp[1]; p.gPx2 = gp[2];
        p.ninv0 = 1 / std::sqrt(1 + 1 / (gp[0] * gp[0])); p.ninv1 = 1 / std::sqrt(1 + 1 / (gp[1] * gp[1])); p.ninv2 = 1 / std::sqrt(1 + 1 / (gp[2] * gp[2]));
        id<MTLBuffer> dtb = nil, invb = nil;
        if (!p.rec709) {
            const Dec &d = *fx.dec; p.decN = (int)d.t.size(); for (int i = 0; i < 9; i++) { p.mat[i] = d.m[i]; p.mi[i] = d.mi[i]; }
            dtb = [D->dev newBufferWithBytes:d.t.data() length:d.t.size() * 4 options:MTLResourceStorageModeShared];
            invb = [D->dev newBufferWithBytes:d.inv.data() length:d.inv.size() * 4 options:MTLResourceStorageModeShared];
        }
        float zero[4] = {0, 0, 0, 0};
        if (!dtb) { dtb = [D->dev newBufferWithBytes:zero length:16 options:MTLResourceStorageModeShared]; invb = dtb; }
        if (!lb) lb = dtb;
        auto img = [&](int iw, int ih) { return [D->dev newBufferWithLength:(size_t)iw * ih * 16 options:MTLResourceStorageModePrivate]; };
        id<MTLCommandBuffer> cb = [cq commandBuffer];
        id<MTLComputeCommandEncoder> e = [cb computeCommandEncoder];
        auto go2 = [&](id<MTLComputePipelineState> ps, int gx, int gy) { [e setComputePipelineState:ps]; [e dispatchThreadgroups:MTLSizeMake((gx + 15) / 16, (gy + 15) / 16, 1) threadsPerThreadgroup:MTLSizeMake(16, 16, 1)]; };
        auto blur = [&](id<MTLBuffer> in, id<MTLBuffer> out, int iw, int ih, float sigma, bool ax) {
            BP b = blurParams(iw, ih, sigma, ax); [e setBuffer:in offset:0 atIndex:0]; [e setBuffer:out offset:0 atIndex:1]; [e setBytes:&b length:sizeof b atIndex:2]; go2(D->blur, iw, ih); };
        id<MTLBuffer> Hb = nil, Bb = nil;
        if (glow) {
            int hh = std::min(540, h), ww = std::max(1, (int)std::lround((double)w * hh / h)), ed[2] = {ww, hh};
            id<MTLBuffer> E = img(ww, hh);
            [e setBuffer:sb offset:sOff atIndex:0]; [e setBuffer:E offset:0 atIndex:1]; [e setBytes:&p length:sizeof p atIndex:2]; [e setBytes:ed length:8 atIndex:3]; [e setBuffer:dtb offset:0 atIndex:4];
            go2(D->down, ww, hh);
            float asp = (float)w / h;
            if (p.hasHal) {
                float sx = .065f / kGateMM[fx.fmt]; id<MTLBuffer> t = img(ww, hh), h1 = img(ww, hh), h2 = img(ww, hh), h3 = img(ww, hh); Hb = img(ww, hh);
                blur(E, t, ww, hh, sx, true); blur(t, h1, ww, hh, sx * asp, false);
                blur(h1, t, ww, hh, sx, true); blur(t, h2, ww, hh, sx * asp, false);
                blur(h2, t, ww, hh, sx, true); blur(t, h3, ww, hh, sx * asp, false);
                int n = ww * hh; [e setComputePipelineState:D->halmix];
                [e setBuffer:h1 offset:0 atIndex:0]; [e setBuffer:h2 offset:0 atIndex:1]; [e setBuffer:h3 offset:0 atIndex:2]; [e setBuffer:Hb offset:0 atIndex:3]; [e setBytes:&n length:4 atIndex:4];
                [e dispatchThreadgroups:MTLSizeMake((n + 255) / 256, 1, 1) threadsPerThreadgroup:MTLSizeMake(256, 1, 1)];
                p.Hw = ww; p.Hh = hh;
            }
            if (p.hasBloom) {
                int w1 = std::max(1, ww / 2), h1_ = std::max(1, hh / 2), w2 = std::max(1, w1 / 2), h2_ = std::max(1, h1_ / 2);
                id<MTLBuffer> a = img(w1, h1_), b = img(w2, h2_), t = img(w2, h2_); Bb = img(w2, h2_);
                int d1[4] = {ww, hh, w1, h1_}, d2[4] = {w1, h1_, w2, h2_};
                [e setBuffer:E offset:0 atIndex:0]; [e setBuffer:a offset:0 atIndex:1]; [e setBytes:d1 length:16 atIndex:2]; go2(D->box2, w1, h1_);
                [e setBuffer:a offset:0 atIndex:0]; [e setBuffer:b offset:0 atIndex:1]; [e setBytes:d2 length:16 atIndex:2]; go2(D->box2, w2, h2_);
                blur(b, t, w2, h2_, .03f / asp, true); blur(t, Bb, w2, h2_, .03f, false);
                p.Bw = w2; p.Bh = h2_;
            }
        }
        if (!Hb) Hb = dtb;
        if (!Bb) Bb = dtb;
        [e setBuffer:sb offset:sOff atIndex:0]; [e setBuffer:db offset:dOff atIndex:1]; [e setBytes:&p length:sizeof p atIndex:2]; [e setBuffer:lb offset:0 atIndex:3];
        [e setBuffer:dtb offset:0 atIndex:4]; [e setBuffer:invb offset:0 atIndex:5]; [e setBuffer:Hb offset:0 atIndex:6]; [e setBuffer:Bb offset:0 atIndex:7];
        go2(D->main, w, h);
        [e endEncoding]; [cb commit]; [cb waitUntilCompleted];
        if (cb.status != MTLCommandBufferStatusCompleted) return false;
        if (st) st->gpuMs = (cb.GPUEndTime - cb.GPUStartTime) * 1000.0;
    }
    return true;
}
}
