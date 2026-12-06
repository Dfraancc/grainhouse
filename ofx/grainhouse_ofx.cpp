// Grainhouse node for DaVinci Resolve (OpenFX). Applies the grade made in Grainhouse.app as a 65^3 LUT.
//
// "Open full editor" saves the node's input frame, opens Grainhouse.app on it and waits. When the user presses
// Apply there, the app writes the baked LUT and the grade, and the node stores both in hidden string params,
// so the grade lives in the Resolve project. Resolve waits while the editor is open.
#include <atomic>
#include <cerrno>
#include <chrono>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <memory>
#include <mutex>
#include <signal.h>
#include <spawn.h>
#include <sys/wait.h>
#include <thread>
#include <unistd.h>

#include "ofxsImageEffect.h"
#include "ghcore.h"

extern char **environ;
namespace fs = std::filesystem;

static const char *kAppPath = "/Applications/Grainhouse.app", *kAppId = "local.grainhouse.app";
static const int kMaxFrameWidth = 2048; // the editor preview needs no more; keeps the hand-off file small

struct Frame { int w = 0, h = 0; std::vector<uint16_t> rgb; }; // half floats, bottom row first like OFX

struct Lut { int N = 0; std::vector<float> data; };

static std::string readFile(const fs::path &p) {
    std::ifstream f(p, std::ios::binary);
    return std::string(std::istreambuf_iterator<char>(f), {});
}

// Box-downscales an RGBA float OFX image into half-float RGB.
static Frame grab(OFX::Image &img) {
    OfxRectI b = img.getBounds();
    int W = b.x2 - b.x1, H = b.y2 - b.y1, s = std::max(1, (W + kMaxFrameWidth - 1) / kMaxFrameWidth);
    Frame f; f.w = W / s; f.h = H / s;
    if (f.w <= 0 || f.h <= 0) return Frame();
    f.rgb.resize((size_t)f.w * f.h * 3);
    for (int y = 0; y < f.h; y++)
        for (int x = 0; x < f.w; x++) {
            float acc[3] = {0, 0, 0};
            for (int dy = 0; dy < s; dy++) {
                const float *p = (const float *)img.getPixelAddress(b.x1 + x * s, b.y1 + y * s + dy);
                for (int dx = 0; p && dx < s; dx++, p += 4)
                    for (int k = 0; k < 3; k++) acc[k] += p[k];
            }
            for (int k = 0; k < 3; k++) f.rgb[((size_t)y * f.w + x) * 3 + k] = gh::toHalf(acc[k] / (s * s));
        }
    return f;
}

class GrainhousePlugin : public OFX::ImageEffect {
    OFX::Clip *src_, *dst_;
    OFX::StringParam *lutP_, *gradeP_;
    OFX::DoubleParam *amount_;
    std::mutex m_;
    std::string lutText_;             // the param text that lut_ was decoded from
    std::shared_ptr<const Lut> lut_;  // null: no grade yet, pass through
    Frame cache_;                     // last rendered input, used if the host gives no image in the button action

public:
    explicit GrainhousePlugin(OfxImageEffectHandle h) : ImageEffect(h) {
        src_ = fetchClip(kOfxImageEffectSimpleSourceClipName);
        dst_ = fetchClip(kOfxImageEffectOutputClipName);
        lutP_ = fetchStringParam("lut");
        gradeP_ = fetchStringParam("grade");
        amount_ = fetchDoubleParam("amount");
    }

    std::shared_ptr<const Lut> currentLut() {
        std::string text;
        lutP_->getValue(text);
        std::lock_guard<std::mutex> lock(m_);
        if (text != lutText_) {
            auto l = std::make_shared<Lut>();
            lut_ = gh::decodeLut(text, l->N, l->data) ? l : nullptr;
            lutText_ = text;
        }
        return lut_;
    }

    void render(const OFX::RenderArguments &args) override {
        std::unique_ptr<OFX::Image> dst(dst_->fetchImage(args.time)), src(src_->fetchImage(args.time));
        if (!dst || !src) OFX::throwSuiteStatusException(kOfxStatFailed);
        if (src->getPixelDepth() != OFX::eBitDepthFloat || src->getPixelComponents() != OFX::ePixelComponentRGBA)
            OFX::throwSuiteStatusException(kOfxStatErrImageFormat);
        { Frame f = grab(*src); std::lock_guard<std::mutex> lock(m_); cache_ = std::move(f); }
        auto lut = currentLut();
        float amt = (float)amount_->getValueAtTime(args.time);
        OfxRectI w = args.renderWindow;
        auto rows = [&](int y0, int y1) {
            for (int y = y0; y < y1; y++) {
                float *d = (float *)dst->getPixelAddress(w.x1, y);
                for (int x = w.x1; d && x < w.x2; x++, d += 4) {
                    const float *s = (const float *)src->getPixelAddress(x, y);
                    if (!s) { d[0] = d[1] = d[2] = d[3] = 0; continue; }
                    float o[3] = {s[0], s[1], s[2]};
                    if (lut) gh::applyLut(lut->data.data(), lut->N, s, o);
                    for (int k = 0; k < 3; k++) d[k] = s[k] + (o[k] - s[k]) * amt;
                    d[3] = s[3];
                }
            }
        };
        int n = std::max(1u, std::thread::hardware_concurrency()), H = w.y2 - w.y1;
        std::vector<std::thread> pool;
        for (int i = 0; i < n; i++) pool.emplace_back(rows, w.y1 + H * i / n, w.y1 + H * (i + 1) / n);
        for (auto &t : pool) t.join();
    }

    void changedParam(const OFX::InstanceChangedArgs &args, const std::string &name) override {
        if (name != "edit") return;
        Frame f;
        try {
            std::unique_ptr<OFX::Image> img(src_->fetchImage(args.time));
            if (img && img->getPixelDepth() == OFX::eBitDepthFloat && img->getPixelComponents() == OFX::ePixelComponentRGBA) f = grab(*img);
        } catch (...) {}
        if (f.w == 0) { std::lock_guard<std::mutex> lock(m_); f = cache_; }
        if (f.w == 0) { sendMessage(OFX::Message::eMessageError, "", "Grainhouse: no frame yet. Show a frame of the clip in the viewer, then try again."); return; }

        const char *home = getenv("HOME");
        fs::path dir = fs::path(home ? home : "/tmp") / "Library/Application Support/Grainhouse/resolve" /
                       (std::to_string(getpid()) + "-" + std::to_string(std::chrono::steady_clock::now().time_since_epoch().count()));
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

        // open -W waits until the editor quits; -n starts a fresh editor even if Grainhouse is already open.
        std::vector<std::string> argv = {"/usr/bin/open", "-n", "-W"};
        if (fs::exists(kAppPath)) argv.push_back(kAppPath); else { argv.push_back("-b"); argv.push_back(kAppId); }
        for (const char *a : {"--args", "--resolve"}) argv.push_back(a);
        argv.push_back(dir.string());
        std::vector<char *> cargv;
        for (auto &a : argv) cargv.push_back(a.data());
        cargv.push_back(nullptr);
        pid_t pid; int status = 0, w = -1;
        bool spawned = posix_spawn(&pid, cargv[0], nullptr, nullptr, cargv.data(), environ) == 0;
        if (spawned) do { w = waitpid(pid, &status, 0); } while (w < 0 && errno == EINTR);
        // Resolve ignores SIGCHLD, so waitpid blocks until open exits and then fails with ECHILD: no status to check.
        bool noStatus = w < 0 && errno == ECHILD;
        if (noStatus) while (kill(pid, 0) == 0) usleep(100000); // in case waitpid returned before open exited
        if (!spawned || (!noStatus && (w < 0 || !WIFEXITED(status) || WEXITSTATUS(status) != 0))) {
            sendMessage(OFX::Message::eMessageError, "", "Grainhouse: cannot open Grainhouse.app. Install it in /Applications.");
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
