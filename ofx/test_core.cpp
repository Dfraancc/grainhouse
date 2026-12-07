// End-to-end check of the Resolve hand-off without Resolve (run by build.sh --test).
//   test_core make <dir>   writes a frame and a grade the way the OFX node does
//   test_core check <dir>  decodes the LUT the app returned with the node's own code and compares it with
//                          the app's live shader on the probe colours (probe.json, written with --autoapply)
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <string>
#include "ghcore.h"

static std::string slurp(const std::string &p) { std::ifstream f(p, std::ios::binary); return std::string(std::istreambuf_iterator<char>(f), {}); }

static std::vector<float> numbers(const std::string &json, const std::string &key) {
    std::vector<float> v;
    size_t i = json.find("\"" + key + "\":[");
    if (i == std::string::npos) return v;
    const char *p = json.c_str() + json.find('[', i) + 1;
    while (*p && *p != ']') { char *e; v.push_back(strtof(p, &e)); p = e; while (*p == ',' || *p == ' ') p++; }
    return v;
}

static int fail(const char *m) { fprintf(stderr, "FAIL  %s\n", m); return 1; }

int main(int argc, char **argv) {
    if (argc != 3) return fail("usage: test_core make|check <dir>");
    std::string mode = argv[1], dir = argv[2];
    if (mode == "make") {
        // 64x36 frame, bottom row first: warm bright top half, dark blue bottom half, so a flip is visible.
        const int W = 64, H = 36;
        std::vector<uint16_t> px;
        for (int y = 0; y < H; y++)
            for (int x = 0; x < W; x++) {
                bool top = y >= H / 2;
                float r = top ? .55f + .2f * x / W : .15f, g = top ? .45f : .2f, b = top ? .35f : .35f + .1f * x / W;
                for (float c : {r, g, b}) px.push_back(gh::toHalf(c));
            }
        std::ofstream f(dir + "/frame.bin", std::ios::binary);
        int32_t hdr[2] = {W, H};
        f.write("GHF1", 4).write((const char *)hdr, 8).write((const char *)px.data(), px.size() * 2);
        std::ofstream(dir + "/grade.json") << R"({"app":"grainhouse","version":1,"S":{"input":2,"tone":1,"look":1,"lookAmt":0.5,"sat":1.1,"lutMix":0.8},)"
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
    return mean < 5e-3 ? 0 : 1;
}
