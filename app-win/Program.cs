// Grainhouse for Windows: a WebView2 shell around index.html. Same bridges and flags as app/main.swift:
// save, lut, resolve (frame.bin and grade.json in, result.lut and result.json out), selftest; --selftest, --resolve <dir>, --autoapply.
// Page side: a script injected before the page defines window.webkit.messageHandlers.* on top of chrome.webview, so index.html is shared as is.
using System.Diagnostics;
using System.IO.Compression;
using System.Net.Http;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Grainhouse;

static class Semver
{
    /// true when a is newer than b ("v1.2.0" vs "1.1.9"; a "-beta" style suffix is ignored)
    public static bool Greater(string a, string b)
    {
        static int[] Parts(string v) => v.Trim(' ', 'v', 'V').Split('.').Select(p => int.TryParse(new string(p.TakeWhile(char.IsDigit).ToArray()), out var n) ? n : 0).ToArray();
        var x = Parts(a); var y = Parts(b);
        for (int i = 0; i < Math.Max(x.Length, y.Length); i++)
        {
            int p = i < x.Length ? x[i] : 0, q = i < y.Length ? y[i] : 0;
            if (p != q) return p > q;
        }
        return false;
    }
    public static bool SelfCheck() =>
        Greater("1.2.0", "1.1.9") && Greater("v1.10.0", "1.9.9") && Greater("2", "1.9.9")
        && !Greater("1.1.0", "1.1.0") && !Greater("1.0.9", "1.1.0") && Greater("1.1.1", "1.1");
}

/// Small settings file in %APPDATA%\Grainhouse (the Mac app uses UserDefaults for the same keys).
sealed class Settings
{
    public double LastUpdateCheck { get; set; }
    public double LastPing { get; set; }
    public string SkipVersion { get; set; } = "";
    public bool Telemetry { get; set; } = true;
    public string TelemetryID { get; set; } = "";
    public bool NoticeShown { get; set; }
    static string PathOf => System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Grainhouse", "settings.json");
    public static Settings Load()
    {
        try { return JsonSerializer.Deserialize<Settings>(File.ReadAllText(PathOf)) ?? new Settings(); } catch { return new Settings(); }
    }
    public void Save()
    {
        try { Directory.CreateDirectory(System.IO.Path.GetDirectoryName(PathOf)!); File.WriteAllText(PathOf, JsonSerializer.Serialize(this)); } catch { }
    }
}

static class Program
{
    public static int ExitCode;
    [DllImport("kernel32.dll")] static extern bool AttachConsole(int pid);

    [STAThread]
    static int Main(string[] args)
    {
        bool selfTest = args.Contains("--selftest"), autoApply = args.Contains("--autoapply");
        string? resolveDir = null;
        int ri = Array.IndexOf(args, "--resolve");
        if (ri >= 0 && ri + 1 < args.Length) resolveDir = args[ri + 1];
        if (selfTest) AttachConsole(-1); // print to the console that started us (GH_SELFTEST_OUT also gets the result)
        if (selfTest && !Semver.SelfCheck()) { Console.WriteLine("FAIL semver compare"); return 1; }
        if (selfTest) Console.WriteLine("semver compare ok");
        Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new MainForm(selfTest, resolveDir, autoApply));
        return ExitCode;
    }
}

sealed class MainForm : Form
{
    // window.webkit.messageHandlers.<name>.postMessage(body): fire and forget for save and selftest, a Promise for lut and resolve.
    const string Shim = @"(() => { const w = window.chrome.webview, pend = new Map(); let n = 0;
      w.addEventListener('message', e => { const m = e.data, p = pend.get(m.id); if(!p) return; pend.delete(m.id); m.err != null ? p.rej(m.err) : p.res(m.val); });
      const mk = (name, reply) => ({postMessage: b => reply ? new Promise((res, rej) => { const id = ++n; pend.set(id, {res, rej}); w.postMessage({id, name, body: b}); }) : w.postMessage({id: 0, name, body: b})});
      window.webkit = {messageHandlers: {save: mk('save'), selftest: mk('selftest'), lut: mk('lut', true), resolve: mk('resolve', true)}}; })();";

    readonly bool selfTest, autoApply;
    readonly string? resolveDir;
    readonly WebView2 web = new();
    readonly Settings settings = Settings.Load();
    readonly string version;
    readonly string telemetryUrl;
    ToolStripMenuItem? telemetryItem;
    static readonly HttpClient http = new() { Timeout = TimeSpan.FromSeconds(5) };

    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);

    public MainForm(bool selfTest, string? resolveDir, bool autoApply)
    {
        this.selfTest = selfTest; this.resolveDir = resolveDir; this.autoApply = autoApply;
        var asm = Assembly.GetExecutingAssembly();
        version = (asm.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion ?? "0").Split('+')[0];
        telemetryUrl = asm.GetCustomAttributes<AssemblyMetadataAttribute>().FirstOrDefault(a => a.Key == "GHTelemetryURL")?.Value ?? "";
        Text = resolveDir != null ? "Grainhouse · DaVinci Resolve node" : "Grainhouse";
        BackColor = Color.FromArgb(19, 19, 20);
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); // the exe carries Grainhouse.ico
        var wa = Screen.PrimaryScreen!.WorkingArea;
        Size = new Size(Math.Min(1440, wa.Width), Math.Min(900, wa.Height));
        MinimumSize = new Size(Math.Min(1100, wa.Width), Math.Min(700, wa.Height));
        StartPosition = FormStartPosition.CenterScreen;
        web.Dock = DockStyle.Fill;
        Controls.Add(web);
        if (!selfTest && resolveDir == null)
        {
            var ms = BuildMenu();
            Controls.Add(ms); MainMenuStrip = ms;
        }
        Load += async (_, _) => await Start();
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        int on = 1; DwmSetWindowAttribute(Handle, 20, ref on, 4); // dark title bar
    }

    MenuStrip BuildMenu()
    {
        var ms = new MenuStrip { Dock = DockStyle.Top };
        var help = new ToolStripMenuItem("&Help");
        help.DropDownItems.Add("Check for &Updates…", null, async (_, _) => await CheckForUpdates(true));
        telemetryItem = new ToolStripMenuItem("Share &anonymous usage count") { Checked = settings.Telemetry, CheckOnClick = true };
        telemetryItem.Click += (_, _) => { settings.Telemetry = telemetryItem.Checked; settings.Save(); };
        help.DropDownItems.Add(telemetryItem);
        help.DropDownItems.Add("&About Grainhouse", null, (_, _) => MessageBox.Show(this, $"Grainhouse {version}", "About Grainhouse"));
        ms.Items.Add(help);
        return ms;
    }

    async Task Start()
    {
        try
        {
            // Separate profile for the Resolve editor: it can run next to the main app, whose browser process uses other options.
            string data = System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Grainhouse", resolveDir != null ? "WebView2-resolve" : selfTest ? "WebView2-test" : "WebView2");
            // CI machines have no GPU: GH_SOFTWARE_GL=1 switches WebGL to SwiftShader.
            string? args = Environment.GetEnvironmentVariable("GH_SOFTWARE_GL") == "1" ? "--use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist" : null;
            var env = await CoreWebView2Environment.CreateAsync(null, data, new CoreWebView2EnvironmentOptions(args));
            await web.EnsureCoreWebView2Async(env);
        }
        catch (Exception ex)
        {
            Console.WriteLine("WebView2 failed: " + ex.Message);
            MessageBox.Show(this, "Grainhouse needs the Microsoft Edge WebView2 Runtime. Install it from https://go.microsoft.com/fwlink/p/?LinkId=2124703 and open Grainhouse again.\n\n" + ex.Message,
                "Grainhouse", MessageBoxButtons.OK, MessageBoxIcon.Error);
            Program.ExitCode = 1; Close(); return;
        }
        var core = web.CoreWebView2;
        core.Settings.IsStatusBarEnabled = false;
        core.Settings.AreDevToolsEnabled = true;
        core.Settings.IsZoomControlEnabled = false;
        await core.AddScriptToExecuteOnDocumentCreatedAsync(Shim);
        core.WebMessageReceived += (_, e) => OnMessage(e.WebMessageAsJson);
        core.SetVirtualHostNameToFolderMapping("grainhouse.app", AppContext.BaseDirectory, CoreWebView2HostResourceAccessKind.Allow);
        string query = selfTest ? "app&selftest" : resolveDir == null ? "app" : autoApply ? "app&resolve&autoapply" : "app&resolve";
        core.Navigate($"https://grainhouse.app/index.html?{query}");
        if (resolveDir != null) StartHeartbeat(resolveDir);
        else if (!selfTest) { await Task.Delay(3000); await AutoChecks(); }
    }

    // The node waits for this editor. app.pid lets it kill a hung editor; "alive" is rewritten every 2 s only while
    // both the app and the page answer, so a stuck UI thread or web process lets it go stale and the node gives up.
    void StartHeartbeat(string dir)
    {
        try { File.WriteAllText(System.IO.Path.Combine(dir, "app.pid"), Environment.ProcessId.ToString()); } catch { }
        string alive = System.IO.Path.Combine(dir, "alive");
        void Beat() { try { File.WriteAllBytes(alive, Array.Empty<byte>()); } catch { } }
        Beat();
        var t = new System.Windows.Forms.Timer { Interval = 2000 };
        t.Tick += async (_, _) => { try { await web.CoreWebView2.ExecuteScriptAsync("1"); Beat(); } catch { } };
        t.Start();
    }

    void Reply(JsonElement id, object? val, string? err = null)
    {
        if (id.ValueKind != JsonValueKind.Number || id.GetInt32() == 0) return;
        string json = err != null ? JsonSerializer.Serialize(new { id = id.GetInt32(), err }) : JsonSerializer.Serialize(new { id = id.GetInt32(), val });
        web.CoreWebView2.PostWebMessageAsJson(json);
    }

    void OnMessage(string json)
    {
        using var doc = JsonDocument.Parse(json);
        var m = doc.RootElement;
        string name = m.GetProperty("name").GetString() ?? "";
        var id = m.GetProperty("id"); var body = m.GetProperty("body");
        switch (name)
        {
            case "selftest":
                bool ok = body.TryGetProperty("ok", out var o) && o.ValueKind == JsonValueKind.True;
                string text = body.TryGetProperty("text", out var t) ? t.GetString() ?? "" : "";
                Console.WriteLine(text);
                if (Environment.GetEnvironmentVariable("GH_SELFTEST_OUT") is { Length: > 0 } f) File.WriteAllText(f, (ok ? "PASS\n" : "FAIL\n") + text);
                if (selfTest) { Program.ExitCode = ok ? 0 : 1; Close(); }
                break;
            case "save": Save(body); break;
            case "lut":
                {
                    string? lut = ReadLut(body.GetString() ?? "");
                    if (lut == null) Reply(id, null, "LUT not found"); else Reply(id, lut);
                    break;
                }
            case "resolve": ResolveMessage(id, body); break;
        }
    }

    void Save(JsonElement body)
    {
        string fname = body.GetProperty("name").GetString() ?? "file";
        byte[] data = Convert.FromBase64String(body.GetProperty("data").GetString() ?? "");
        string ext = System.IO.Path.GetExtension(fname).TrimStart('.');
        using var dlg = new SaveFileDialog { FileName = fname, Filter = ext.Length > 0 ? $"{ext.ToUpperInvariant()} file (*.{ext})|*.{ext}|All files (*.*)|*.*" : "All files (*.*)|*.*", OverwritePrompt = true };
        if (dlg.ShowDialog(this) != DialogResult.OK) return;
        try { File.WriteAllBytes(dlg.FileName, data); }
        catch (Exception ex) { MessageBox.Show(this, ex.Message, "Grainhouse", MessageBoxButtons.OK, MessageBoxIcon.Error); }
    }

    // Bundled LUT library: the text of luts/<relative path>. .cube files are stored raw-deflated as <path>.z.
    string? ReadLut(string rel)
    {
        if (rel.StartsWith('/') || rel.StartsWith('\\') || rel.Contains("..") || rel.Contains(':')) return null;
        string path = System.IO.Path.Combine(AppContext.BaseDirectory, "luts", rel.Replace('/', System.IO.Path.DirectorySeparatorChar));
        try
        {
            if (!rel.EndsWith(".cube")) return File.ReadAllText(path, Encoding.UTF8);
            using var fs = File.OpenRead(path + ".z");
            using var z = new DeflateStream(fs, CompressionMode.Decompress);
            using var r = new StreamReader(z, Encoding.UTF8);
            return r.ReadToEnd();
        }
        catch { return null; }
    }

    void ResolveMessage(JsonElement id, JsonElement body)
    {
        if (resolveDir == null || !body.TryGetProperty("op", out var opEl)) { Reply(id, null, "bad message"); return; }
        string dir = resolveDir;
        switch (opEl.GetString())
        {
            case "frame":
                try { Reply(id, Convert.ToBase64String(File.ReadAllBytes(System.IO.Path.Combine(dir, "frame.bin")))); }
                catch { Reply(id, null, "No frame from Resolve"); }
                break;
            case "grade":
                try { Reply(id, File.ReadAllText(System.IO.Path.Combine(dir, "grade.json"), Encoding.UTF8)); } catch { Reply(id, ""); }
                break;
            case "apply":
                try
                {
                    string lut = body.GetProperty("lut").GetString()!, grade = body.GetProperty("grade").GetString()!;
                    var utf8 = new UTF8Encoding(false);
                    if (body.TryGetProperty("probe", out var pr) && pr.ValueKind == JsonValueKind.String) File.WriteAllText(System.IO.Path.Combine(dir, "probe.json"), pr.GetString()!, utf8);
                    File.WriteAllText(System.IO.Path.Combine(dir, "result.json"), grade, utf8);
                    File.WriteAllText(System.IO.Path.Combine(dir, "result.lut"), lut, utf8); // written last: the node checks for it
                }
                catch (Exception ex) { Reply(id, null, ex.Message); break; }
                Reply(id, true);
                BeginInvoke(() => Close());
                break;
            case "cancel":
                Reply(id, true);
                BeginInvoke(() => Close());
                break;
            default: Reply(id, null, "unknown op"); break;
        }
    }

    // ---- updates and anonymous usage count (never in --selftest or --resolve) ----
    static double Now() => DateTimeOffset.UtcNow.ToUnixTimeSeconds();

    async Task AutoChecks()
    {
        if (Now() - settings.LastUpdateCheck > 86400) { settings.LastUpdateCheck = Now(); settings.Save(); await CheckForUpdates(false); }
        await Ping();
    }

    async Task CheckForUpdates(bool manual)
    {
        string? tag = null, htmlUrl = null, assetUrl = null, notes = "";
        try
        {
            using var req = new HttpRequestMessage(HttpMethod.Get, "https://api.github.com/repos/Dfraancc/grainhouse/releases/latest");
            req.Headers.UserAgent.ParseAdd($"Grainhouse/{version}");
            req.Headers.Accept.ParseAdd("application/vnd.github+json");
            using var resp = await http.SendAsync(req);
            using var doc = JsonDocument.Parse(await resp.Content.ReadAsStringAsync());
            var j = doc.RootElement;
            tag = j.GetProperty("tag_name").GetString()?.Trim('v', 'V');
            htmlUrl = j.TryGetProperty("html_url", out var h) ? h.GetString() : null;
            notes = string.Join("\n", (j.TryGetProperty("body", out var b) ? b.GetString() ?? "" : "").Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).Take(6));
            if (j.TryGetProperty("assets", out var assets))
                foreach (var a in assets.EnumerateArray())
                    if (a.GetProperty("name").GetString()?.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) == true) { assetUrl = a.GetProperty("browser_download_url").GetString(); break; }
        }
        catch { tag = null; }
        if (tag == null) { if (manual) MessageBox.Show(this, "Check your connection and try again.", "Could not check for updates"); return; }
        if (!Semver.Greater(tag, version)) { if (manual) MessageBox.Show(this, $"Grainhouse {version} is the latest version.", "You're up to date"); return; }
        if (!manual && settings.SkipVersion == tag) return;
        var download = new TaskDialogButton("Download"); var later = new TaskDialogButton("Later"); var skip = new TaskDialogButton("Skip this version");
        var r = TaskDialog.ShowDialog(this, new TaskDialogPage { Caption = "Grainhouse", Heading = $"Grainhouse {tag} is available", Text = $"You have {version}.\n\n{notes}", Buttons = { download, later, skip } });
        if (r == download && (assetUrl ?? htmlUrl) is { } url) Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
        else if (r == skip) { settings.SkipVersion = tag; settings.Save(); }
    }

    // once a day: {id, v, os, arch}. id is a random GUID made here, nothing else identifies the user.
    async Task Ping()
    {
        if (!settings.Telemetry || !telemetryUrl.StartsWith("http") || Now() - settings.LastPing <= 86400) return;
        if (!settings.NoticeShown)
        {
            settings.NoticeShown = true; settings.Save();
            MessageBox.Show(this, "Grainhouse sends a random ID, its version, Windows version and CPU type once a day. Turn it off in the Help menu.", "Anonymous usage count");
        }
        if (settings.TelemetryID.Length == 0) { settings.TelemetryID = Guid.NewGuid().ToString().ToUpperInvariant(); settings.Save(); }
        try
        {
            var v = Environment.OSVersion.Version;
            string arch = RuntimeInformation.OSArchitecture == Architecture.Arm64 ? "arm64" : "x86_64";
            var body = JsonSerializer.Serialize(new { id = settings.TelemetryID, v = version, os = $"Windows {v.Major}.{v.Build}", arch });
            using var resp = await http.PostAsync(telemetryUrl, new StringContent(body, Encoding.UTF8, "application/json"));
            if (resp.IsSuccessStatusCode) { settings.LastPing = Now(); settings.Save(); }
        }
        catch { }
    }
}
