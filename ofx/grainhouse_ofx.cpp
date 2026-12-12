// Grainhouse node for DaVinci Resolve (OpenFX). Applies the grade made in Grainhouse.app as a 65^3 LUT, plus the
// film effects (grain, halation, bloom) with the parameters stored in the grade (ghcore.h / gheffects.h).
//
// "Open full editor" saves the node's input frame, opens Grainhouse.app on it and waits. When the user presses
// Apply there, the app writes the baked LUT and the grade, and the node stores both in hidden string params,
// so the grade lives in the Resolve project. Resolve waits while the editor is open.
#include <atomic>
#include <cerrno>
#include <chrono>
#include <cstdio>
#include <ctime>
#include <filesystem>
#include <fstream>
#include <memory>
#include <mutex>
#include <thread>
#ifdef _WIN32
#define NOMINMAX
#include <windows.h>
#else
#include <signal.h>
#include <spawn.h>
#include <sys/wait.h>
#include <unistd.h>
#endif

#include "ofxsImageEffect.h"
#include "ghcore.h"
#include "gheffects.h"
#ifdef GH_METAL
#include "ghmetal.h" // macOS only: build.sh defines GH_METAL, the Win64 CMake build never does
#endif

namespace fs = std::filesystem;
static const int kMaxFrameWidth = 2048; // the editor preview needs no more; keeps the hand-off file small

// ---- the editor process: macOS opens Grainhouse.app, Windows starts Grainhouse.exe; both run it with --resolve <dir> ----
#ifdef _WIN32
struct Proc { HANDLE h = nullptr; };
static const char *kEditorMissing = "Grainhouse: cannot start Grainhouse.exe. Install Grainhouse for Windows first.";
static fs::path envPath(const char *name) { const char *v = getenv(name); return v ? fs::path(v) : fs::path(); }
static fs::path workRoot() { fs::path b = envPath("LOCALAPPDATA"); if (b.empty()) b = fs::temp_directory_path(); return b / "Grainhouse" / "resolve"; }
static unsigned long selfPid() { return GetCurrentProcessId(); }
static void sleepMs(int ms) { Sleep(ms); }
static bool spawnEditor(const fs::path &dir, Proc &p) {
    fs::path exe;
    for (const char *base : {"ProgramW6432", "ProgramFiles"}) { fs::path c = envPath(base) / "Grainhouse" / "Grainhouse.exe"; if (!envPath(base).empty() && fs::exists(c)) { exe = c; break; } }
    if (exe.empty()) { fs::path c = envPath("LOCALAPPDATA") / "Programs" / "Grainhouse" / "Grainhouse.exe"; if (fs::exists(c)) exe = c; }
    if (exe.empty()) return false;
    std::wstring cmd = L"\"" + exe.wstring() + L"\" --resolve \"" + dir.wstring() + L"\"";
    STARTUPINFOW si = {sizeof si}; PROCESS_INFORMATION pi = {};
    if (!CreateProcessW(nullptr, cmd.data(), nullptr, nullptr, FALSE, 0, nullptr, nullptr, &si, &pi)) return false;
    CloseHandle(pi.hThread); p.h = pi.hProcess; return true;
}
// true once the editor has exited; failed: it did not exit cleanly
static bool pollExit(Proc &p, bool &failed) {
    if (WaitForSingleObject(p.h, 0) != WAIT_OBJECT_0) return false;
    DWORD code = 1; GetExitCodeProcess(p.h, &code); failed = code != 0; return true;
}
static void killEditor(Proc &p, long appPid) {
    if (appPid > 4) if (HANDLE a = OpenProcess(PROCESS_TERMINATE, FALSE, (DWORD)appPid)) { TerminateProcess(a, 1); CloseHandle(a); }
    TerminateProcess(p.h, 1);
}
static void closeProc(Proc &p) { if (p.h) CloseHandle(p.h); p.h = nullptr; }
#else
extern char **environ;
struct Proc { pid_t pid = 0; };
static const char *kAppPath = "/Applications/Grainhouse.app", *kAppId = "local.grainhouse.app";
static const char *kEditorMissing = "Grainhouse: cannot open Grainhouse.app. Install it in /Applications.";
static fs::path workRoot() { const char *home = getenv("HOME"); return fs::path(home ? home : "/tmp") / "Library/Application Support/Grainhouse/resolve"; }
static unsigned long selfPid() { return (unsigned long)getpid(); }
static void sleepMs(int ms) { usleep(ms * 1000); }
static bool spawnEditor(const fs::path &dir, Proc &p) {
    // open -W waits until the editor quits; -n starts a fresh editor even if Grainhouse is already open.
    std::vector<std::string> argv = {"/usr/bin/open", "-n", "-W"};
    if (fs::exists(kAppPath)) argv.push_back(kAppPath); else { argv.push_back("-b"); argv.push_back(kAppId); }
    for (const char *a : {"--args", "--resolve"}) argv.push_back(a);
    argv.push_back(dir.string());
    std::vector<char *> cargv;
    for (auto &a : argv) cargv.push_back(a.data());
    cargv.push_back(nullptr);
    return posix_spawn(&p.pid, cargv[0], nullptr, nullptr, cargv.data(), environ) == 0;
}
static bool pollExit(Proc &p, bool &failed) {
    int status = 0;
    pid_t w = waitpid(p.pid, &status, WNOHANG);
    if (w == p.pid) { failed = !WIFEXITED(status) || WEXITSTATUS(status) != 0; return true; }
    // Resolve ignores SIGCHLD, so open may leave no status to read (ECHILD): then liveness is all we can check.
    if (w < 0 && errno != EINTR && kill(p.pid, 0) != 0) return true;
    return false;
}
static void killEditor(Proc &p, long appPid) { if (appPid > 1) kill((pid_t)appPid, SIGKILL); kill(p.pid, SIGTERM); }
static void closeProc(Proc &) {}
#endif

using gh::Frame;

// Which path renders: one line per path and process in <Grainhouse folder>/node.log (path, size, ms), so Resolve's choice can be read
// without a render. Never per frame; any failure to write is ignored.
static void logPath(bool metal, int W, int H, double ms) {
    static std::atomic<bool> done[2];
    if (done[metal].exchange(true)) return;
    try {
        std::error_code ec; fs::path d = workRoot().parent_path(); fs::create_directories(d, ec);
        char line[160]; time_t t = time(nullptr); char ts[24]; strftime(ts, sizeof ts, "%Y-%m-%d %H:%M:%S", localtime(&t));
        snprintf(line, sizeof line, "%s pid %lu path %s size %dx%d first frame %.1f ms\n", ts, selfPid(), metal ? "metal" : "cpu", W, H, ms);
        std::ofstream(d / "node.log", std::ios::app) << line;
    } catch (...) {}
}

struct Lut { int N = 0; std::vector<float> data; uint64_t id = 0; }; // id: new for every decoded LUT, so the GPU copy is reused until it changes

static std::string readFile(const fs::path &p) {
    std::ifstream f(p, std::ios::binary);
    return std::string(std::istreambuf_iterator<char>(f), {});
}

// Box-downscales an RGBA float OFX image into half-float RGB.
static Frame grab(OFX::Image &img) {
    OfxRectI b = img.getBounds();
    return gh::grabFrame(b.x2 - b.x1, b.y2 - b.y1, kMaxFrameWidth, [&](int y) { return (const float *)img.getPixelAddress(b.x1, b.y1 + y); });
}

class GrainhousePlugin : public OFX::ImageEffect {
    OFX::Clip *src_, *dst_;
    OFX::StringParam *lutP_, *gradeP_;
    OFX::DoubleParam *amount_, *grain_;
    OFX::BooleanParam *fx_, *grainOv_;
    std::mutex m_;
    std::string lutText_;             // the param text that lut_ was decoded from
    std::shared_ptr<const Lut> lut_;  // null: no grade yet, pass through
    Frame cache_;                     // input grabbed by render() on request, if the host gives no image in the button action
    bool wantFrame_ = false;          // set by the button when the host gave no image: the next render grabs one

public:
    explicit GrainhousePlugin(OfxImageEffectHandle h) : ImageEffect(h) {
        src_ = fetchClip(kOfxImageEffectSimpleSourceClipName);
        dst_ = fetchClip(kOfxImageEffectOutputClipName);
        lutP_ = fetchStringParam("lut");
        gradeP_ = fetchStringParam("grade");
        amount_ = fetchDoubleParam("amount");
        fx_ = fetchBooleanParam("fx");
        grainOv_ = fetchBooleanParam("grainOv");
        grain_ = fetchDoubleParam("grain");
    }

    std::shared_ptr<const Lut> currentLut() {
        std::string text;
        lutP_->getValue(text);
        std::lock_guard<std::mutex> lock(m_);
        if (text != lutText_) {
            static std::atomic<uint64_t> ids{0};
            auto l = std::make_shared<Lut>(); l->id = ++ids;
            lut_ = gh::decodeLut(text, l->N, l->data) ? l : nullptr;
            lutText_ = text;
        }
        return lut_;
    }

#ifdef GH_METAL
    // Resolve hands id<MTLBuffer>s and its own command queue: the effects render on the GPU, no CPU round trip.
    void renderMetal(const OFX::RenderArguments &args) {
        std::unique_ptr<OFX::Image> dst(dst_->fetchImage(args.time)), src(src_->fetchImage(args.time));
        if (!dst || !src) OFX::throwSuiteStatusException(kOfxStatFailed);
        OfxRectI w = args.renderWindow, sb = src->getBounds(), db = dst->getBounds();
        int W = w.x2 - w.x1, H = w.y2 - w.y1;
        if (W <= 0 || H <= 0) return;
        int sr = src->getRowBytes(), dr = dst->getRowBytes();
        if (sr <= 0 || dr <= 0 || !src->getPixelData() || !dst->getPixelData()) OFX::throwSuiteStatusException(kOfxStatErrImageFormat);
        { std::lock_guard<std::mutex> lock(m_); // the button asked for a frame: read this one back from the GPU, once
          if (wantFrame_) { std::vector<float> px; // whole input image, as the CPU path grabs it
              int bw = sb.x2 - sb.x1, bh = sb.y2 - sb.y1;
              if (gh::metalReadback(args.pMetalCmdQ, src->getPixelData(), (size_t)sr, bw, bh, px)) {
                  cache_ = gh::grabFrame(bw, bh, kMaxFrameWidth, [&](int y) { return px.data() + (size_t)y * bw * 4; }); wantFrame_ = false; } } }
        auto lut = currentLut();
        float amt = (float)amount_->getValueAtTime(args.time);
        gh::Fx fx;
        if (lut && fx_->getValueAtTime(args.time)) {
            std::string grade; gradeP_->getValue(grade);
            fx = gh::parseFx(grade);
            if (grainOv_->getValueAtTime(args.time)) fx.grain = (float)grain_->getValueAtTime(args.time);
        }
        size_t so = (size_t)(w.y1 - sb.y1) * sr + (size_t)(w.x1 - sb.x1) * 16, dof = (size_t)(w.y1 - db.y1) * dr + (size_t)(w.x1 - db.x1) * 16;
        if (!gh::metalRender(args.pMetalCmdQ, src->getPixelData(), so, (size_t)sr, dst->getPixelData(), dof, (size_t)dr, W, H,
                             lut ? lut->data.data() : nullptr, lut ? lut->N : 0, lut ? lut->id : 0, fx, amt, (float)args.time))
            OFX::throwSuiteStatusException(kOfxStatFailed);
    }
#endif

    void render(const OFX::RenderArguments &args) override {
        auto t0 = std::chrono::steady_clock::now();
        OfxRectI rw = args.renderWindow;
        auto ms = [&] { return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count(); };
#ifdef GH_METAL
        if (args.isEnabledMetalRender) { renderMetal(args); logPath(true, rw.x2 - rw.x1, rw.y2 - rw.y1, ms()); return; }
#endif
        renderCpu(args);
        logPath(false, rw.x2 - rw.x1, rw.y2 - rw.y1, ms());
    }

    void renderCpu(const OFX::RenderArguments &args) {
        std::unique_ptr<OFX::Image> dst(dst_->fetchImage(args.time)), src(src_->fetchImage(args.time));
        if (!dst || !src) OFX::throwSuiteStatusException(kOfxStatFailed);
        if (src->getPixelDepth() != OFX::eBitDepthFloat || src->getPixelComponents() != OFX::ePixelComponentRGBA)
            OFX::throwSuiteStatusException(kOfxStatErrImageFormat);
        { std::lock_guard<std::mutex> lock(m_); // grab only on request: a full-frame copy per render would slow playback
          if (wantFrame_) { cache_ = grab(*src); wantFrame_ = false; } }
        auto lut = currentLut();
        float amt = (float)amount_->getValueAtTime(args.time);
        OfxRectI w = args.renderWindow;
        int W = w.x2 - w.x1, H = w.y2 - w.y1;
        if (W <= 0 || H <= 0) return;
        const float *s0 = (const float *)src->getPixelAddress(w.x1, w.y1);
        float *d0 = (float *)dst->getPixelAddress(w.x1, w.y1);
        if (!s0 || !d0) OFX::throwSuiteStatusException(kOfxStatFailed);
        if (!lut) { // no grade yet: pass through
            for (int y = 0; y < H; y++) std::memcpy((float *)dst->getPixelAddress(w.x1, w.y1 + y), (const float *)src->getPixelAddress(w.x1, w.y1 + y), (size_t)W * 16);
            return;
        }
        gh::Fx fx;
        if (fx_->getValueAtTime(args.time)) {
            std::string grade; gradeP_->getValue(grade);
            fx = gh::parseFx(grade);
            if (grainOv_->getValueAtTime(args.time)) fx.grain = (float)grain_->getValueAtTime(args.time);
        }
        // Rows may be padded or flipped by the host: the stride is the real distance between two rows.
        auto stride = [&](OFX::Image &im, const float *p0) { return H > 1 ? (const float *)im.getPixelAddress(w.x1, w.y1 + 1) - p0 : (ptrdiff_t)W * 4; };
        gh::renderFx(s0, stride(*src, s0), d0, stride(*dst, d0), W, H, lut->data.data(), lut->N, fx, amt, (float)args.time);
    }

    void changedParam(const OFX::InstanceChangedArgs &args, const std::string &name) override {
        if (name != "edit") return;
        Frame f;
        try {
            std::unique_ptr<OFX::Image> img(src_->fetchImage(args.time));
            if (img && img->getPixelDepth() == OFX::eBitDepthFloat && img->getPixelComponents() == OFX::ePixelComponentRGBA) f = grab(*img);
        } catch (...) {}
        if (f.w == 0) { std::lock_guard<std::mutex> lock(m_); f = std::move(cache_); cache_ = Frame(); if (f.w == 0) wantFrame_ = true; }
        if (f.w == 0) { sendMessage(OFX::Message::eMessageError, "", "Grainhouse: no frame yet. Move the playhead one frame, then press Open full editor again."); return; }

        fs::path dir = workRoot() / (std::to_string(selfPid()) + "-" + std::to_string(std::chrono::steady_clock::now().time_since_epoch().count()));
        std::error_code ec;
        fs::create_directories(dir, ec);
        {
            std::ofstream out(dir / "frame.bin", std::ios::binary);
            int32_t hdr[2] = {f.w, f.h};
            out.write("GHF1", 4).write((const char *)hdr, 8).write((const char *)f.rgb.data(), f.rgb.size() * 2);
            std::string grade; gradeP_->getValue(grade);
            std::ofstream(dir / "grade.json", std::ios::binary) << grade;
            if (!out) { sendMessage(OFX::Message::eMessageError, "", "Grainhouse: cannot write " + dir.string()); return; }
        }

        Proc pr;
        if (!spawnEditor(dir, pr)) {
            sendMessage(OFX::Message::eMessageError, "", kEditorMissing);
            fs::remove_all(dir, ec);
            return;
        }
        // Wait for the editor, but never on a hung one: it rewrites "alive" every 2 s while it answers (app/main.swift).
        bool exited = false, failed = false, hung = false;
        auto t0 = std::chrono::steady_clock::now();
        auto age = [&](const fs::path &p) { // seconds since p changed, or since launch if it does not exist yet
            std::error_code e; auto t = fs::last_write_time(p, e);
            if (e) return std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
            return std::chrono::duration<double>(fs::file_time_type::clock::now() - t).count(); };
        while (!exited) {
            if (pollExit(pr, failed)) { exited = true; break; }
            if (age(dir / "alive") > (fs::exists(dir / "alive") ? 20 : 60)) { hung = true; break; } // 60 s to start up
            sleepMs(100);
        }
        if (hung) {
            killEditor(pr, atol(readFile(dir / "app.pid").c_str()));
            closeProc(pr);
            sendMessage(OFX::Message::eMessageError, "", "Grainhouse: the editor stopped responding and was closed. The node is unchanged.");
            fs::remove_all(dir, ec);
            return;
        }
        closeProc(pr);
        if (failed && !fs::exists(dir / "result.lut")) {
            sendMessage(OFX::Message::eMessageError, "", kEditorMissing);
            fs::remove_all(dir, ec);
            return;
        }

        if (fs::exists(dir / "result.lut")) {
            std::string lut = readFile(dir / "result.lut"), grade = readFile(dir / "result.json"), back;
            int N; std::vector<float> check;
            if (!gh::decodeLut(lut, N, check)) {
                sendMessage(OFX::Message::eMessageError, "", "Grainhouse: the editor returned an unreadable grade.");
            } else {
                beginEditBlock("Grainhouse grade");
                lutP_->setValue(lut);
                gradeP_->setValue(grade);
                endEditBlock();
                lutP_->getValue(back);
                if (back.size() != lut.size())
                    sendMessage(OFX::Message::eMessageError, "", "Grainhouse: Resolve did not keep the whole grade (" +
                                std::to_string(back.size()) + " of " + std::to_string(lut.size()) + " bytes).");
            }
        }
        fs::remove_all(dir, ec);
    }
};

mDeclarePluginFactory(GrainhouseFactory, {}, {});

void GrainhouseFactory::describe(OFX::ImageEffectDescriptor &desc) {
    desc.setLabels("Grainhouse", "Grainhouse", "Grainhouse");
    desc.setPluginGrouping("Grainhouse");
    desc.setPluginDescription("Film-look grade from Grainhouse. Press Open full editor, grade, then Apply.");
    desc.addSupportedContext(OFX::eContextFilter);
    desc.addSupportedContext(OFX::eContextGeneral);
    desc.addSupportedBitDepth(OFX::eBitDepthFloat);
    desc.setSingleInstance(false);
    desc.setHostFrameThreading(false);
    desc.setSupportsMultiResolution(false);
    desc.setSupportsTiles(false); // full frames, so the cached input frame is whole
    desc.setTemporalClipAccess(false);
    desc.setRenderTwiceAlways(false);
    desc.setSupportsMultipleClipPARs(false);
    desc.setRenderThreadSafety(OFX::eRenderFullySafe);
#ifdef GH_METAL
    desc.setSupportsMetalRender(true); // CPU render stays: the host picks it when Metal is off
#endif
}

void GrainhouseFactory::describeInContext(OFX::ImageEffectDescriptor &desc, OFX::ContextEnum) {
    OFX::ClipDescriptor *src = desc.defineClip(kOfxImageEffectSimpleSourceClipName);
    src->addSupportedComponent(OFX::ePixelComponentRGBA);
    src->setTemporalClipAccess(false);
    src->setSupportsTiles(false);
    OFX::ClipDescriptor *dst = desc.defineClip(kOfxImageEffectOutputClipName);
    dst->addSupportedComponent(OFX::ePixelComponentRGBA);
    dst->setSupportsTiles(false);

    OFX::PageParamDescriptor *page = desc.definePageParam("Controls");
    OFX::PushButtonParamDescriptor *edit = desc.definePushButtonParam("edit");
    edit->setLabels("Open full editor", "Open full editor", "Open full editor");
    edit->setHint("Opens this frame in Grainhouse. Grade it there and press Apply to Resolve.");
    page->addChild(*edit);
    OFX::DoubleParamDescriptor *amount = desc.defineDoubleParam("amount");
    amount->setLabels("Amount", "Amount", "Amount");
    amount->setDefault(1);
    amount->setRange(0, 1);
    amount->setDisplayRange(0, 1);
    page->addChild(*amount);
    OFX::BooleanParamDescriptor *fx = desc.defineBooleanParam("fx");
    fx->setLabels("Film effects", "Film effects", "Film effects");
    fx->setHint("Grain, halation and bloom from the grade. Turn off for fast playback.");
    fx->setDefault(true);
    page->addChild(*fx);
    OFX::BooleanParamDescriptor *gov = desc.defineBooleanParam("grainOv");
    gov->setLabels("Override grain", "Override grain", "Override grain");
    gov->setHint("Use the Grain amount below instead of the amount in the grade.");
    gov->setDefault(false);
    page->addChild(*gov);
    OFX::DoubleParamDescriptor *grain = desc.defineDoubleParam("grain");
    grain->setLabels("Grain amount", "Grain amount", "Grain amount");
    grain->setDefault(0.5);
    grain->setRange(0, 1);
    grain->setDisplayRange(0, 1);
    page->addChild(*grain);
    for (const char *n : {"lut", "grade"}) {
        OFX::StringParamDescriptor *p = desc.defineStringParam(n);
        p->setLabels(n, n, n);
        p->setIsSecret(true);
        p->setAnimates(false);
        p->setDefault("");
        p->setStringType(OFX::eStringTypeSingleLine);
        page->addChild(*p);
    }
}

OFX::ImageEffect *GrainhouseFactory::createInstance(OfxImageEffectHandle h, OFX::ContextEnum) {
    return new GrainhousePlugin(h);
}

namespace OFX { namespace Plugin {
void getPluginIDs(OFX::PluginFactoryArray &ids) {
    static GrainhouseFactory p("local.grainhouse.ofx", 1, 0);
    ids.push_back(&p);
}
}}
