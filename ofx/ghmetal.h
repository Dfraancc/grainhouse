// Metal back end of the film effects (macOS only; build.sh defines GH_METAL, the Win64 CMake never sees this file).
// Same maths as renderFx in gheffects.h, as compute kernels compiled from source at load, so any macOS target works.
#pragma once
#include "gheffects.h"

namespace gh {
struct MetalStats { double gpuMs = 0; };
// True when a Metal device exists and the kernels compiled.
bool metalAvailable();
// Renders one frame between two id<MTLBuffer>s (RGBA float, rows `rowBytes` apart, first row of the render window at `off`),
// on the command queue the host gave (or the default queue when cq is null), and waits for it. lut == null: effects off, copy.
// lutId changes whenever lut changes, so the device copy of the LUT is reused between frames.
bool metalRender(void *cq, void *srcBuf, size_t srcOff, size_t srcRow, void *dstBuf, size_t dstOff, size_t dstRow, int w, int h,
                 const float *lut, int N, uint64_t lutId, const Fx &fx, float amount, float seed, MetalStats *st = nullptr);
// Reads a w x h RGBA float image (rows rowBytes apart, from the start of the buffer) back to the CPU: a blit to a shared buffer on
// the host's queue. Only for the hand-off frame, on request.
bool metalReadback(void *cq, void *buf, size_t rowBytes, int w, int h, std::vector<float> &out);
// Test helpers: shared (CPU-visible) buffers on the default device.
void *metalNewBuffer(size_t bytes);
float *metalContents(void *buf);
void metalRelease(void *buf);
}
