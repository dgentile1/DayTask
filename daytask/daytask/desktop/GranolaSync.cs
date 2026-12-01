using System.Diagnostics;
using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace DayTask.Desktop;

// Granola meeting notes through Granola's official MCP server (https://mcp.granola.ai/mcp), which
// works on every Granola plan (the free plan sees the last 30 days). DayTask signs in as you with a
// device code: you approve it once in the browser, and the refresh token is kept on this computer,
// encrypted for your Windows account. Nothing here talks to Supabase; the page saves the notes.

/// <summary>A Granola failure with a message fit to show in the page.</summary>
internal class GranolaException(string message) : Exception(message);

/// <summary>Granola's hourly limit was reached; what was fetched so far is kept.</summary>
internal sealed class GranolaRateLimitedException(string message) : GranolaException(message);

/// <summary>The saved sign-in no longer works (revoked, expired): connect again.</summary>
internal sealed class GranolaSignedOutException(string message) : GranolaException(message);

/// <summary>The Granola sign-in, kept in %APPDATA%\DayTask\granola-login.bin, encrypted with Windows DPAPI.</summary>
internal sealed record GranolaLogin(string ClientId, string RefreshToken, string? Email, string? Plan);

internal static class GranolaLoginStore
{
    private static readonly byte[] Entropy = Encoding.UTF8.GetBytes("DayTask.Granola.MCP.v1");
    private static string Folder => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "DayTask");
    private static string FilePath => Path.Combine(Folder, "granola-login.bin");

    public static GranolaLogin? Load()
    {
        try
        {
            if (!File.Exists(FilePath)) return null;
            var plain = ProtectedData.Unprotect(File.ReadAllBytes(FilePath), Entropy, DataProtectionScope.CurrentUser);
            var login = JsonSerializer.Deserialize<GranolaLogin>(plain);
            return string.IsNullOrEmpty(login?.RefreshToken) || string.IsNullOrEmpty(login.ClientId) ? null : login;
        }
        catch (Exception ex) when (ex is IOException or CryptographicException or UnauthorizedAccessException or JsonException) { return null; }
    }

    public static void Save(GranolaLogin login)
    {
        Directory.CreateDirectory(Folder);
        File.WriteAllBytes(FilePath, ProtectedData.Protect(JsonSerializer.SerializeToUtf8Bytes(login), Entropy, DataProtectionScope.CurrentUser));
        RemoveOldApiKey();
    }

    public static void Remove()
    {
        try { File.Delete(FilePath); } catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }
        RemoveOldApiKey();
    }

    // DayTask 1.4.0 kept a Granola API key here; MCP replaced it.
    private static void RemoveOldApiKey()
    {
        try { File.Delete(Path.Combine(Folder, "granola-key.bin")); } catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }
    }
}

internal sealed record GranolaDeviceCode(string DeviceCode, string UserCode, string VerificationUri, string VerificationUriComplete, int Interval, int ExpiresIn);
internal sealed record GranolaTokens(string AccessToken, string? RefreshToken);

/// <summary>OAuth with Granola's sign-in server: register DayTask once, device-code sign-in, refresh, revoke.</summary>
internal static class GranolaAuth
{
    private const string Base = "https://mcp-auth.granola.ai/oauth2/";
    public const string Resource = "https://mcp.granola.ai/mcp";
    private const string Scope = "openid offline_access";
    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(30) };

    private static async Task<JsonNode> PostFormAsync(string path, Dictionary<string, string> form, CancellationToken ct)
    {
        try
        {
            using var res = await Http.PostAsync(Base + path, new FormUrlEncodedContent(form), ct);
            return JsonNode.Parse(await res.Content.ReadAsStringAsync(ct)) ?? new JsonObject();
        }
        catch (HttpRequestException ex) { throw new GranolaException($"couldn't reach Granola ({ex.Message})"); }
        catch (JsonException) { throw new GranolaException("Granola's sign-in sent an unexpected reply"); }
    }

    /// <summary>Register DayTask as a public client (dynamic client registration). Done once per computer.</summary>
    public static async Task<string> RegisterAsync(CancellationToken ct)
    {
        var body = new JsonObject
        {
            ["client_name"] = "DayTask desktop",
            ["grant_types"] = new JsonArray("urn:ietf:params:oauth:grant-type:device_code", "refresh_token", "authorization_code"),
            ["response_types"] = new JsonArray("code"),
            // Required by Granola's registration; DayTask signs in with a device code and never uses it.
            ["redirect_uris"] = new JsonArray("http://127.0.0.1:53682/callback"),
            ["token_endpoint_auth_method"] = "none",
            ["scope"] = Scope,
        };
        try
        {
            using var res = await Http.PostAsync(Base + "register", new StringContent(body.ToJsonString(), Encoding.UTF8, "application/json"), ct);
            var reply = JsonNode.Parse(await res.Content.ReadAsStringAsync(ct));
            return reply?["client_id"]?.GetValue<string>()
                ?? throw new GranolaException($"Granola wouldn't register DayTask ({reply?["error_description"] ?? reply?["error"] ?? (int)res.StatusCode})");
        }
        catch (HttpRequestException ex) { throw new GranolaException($"couldn't reach Granola ({ex.Message})"); }
    }

    public static async Task<GranolaDeviceCode> StartDeviceSignInAsync(string clientId, CancellationToken ct)
    {
        var r = await PostFormAsync("device_authorization", new() { ["client_id"] = clientId, ["scope"] = Scope, ["resource"] = Resource }, ct);
        if (r["device_code"]?.GetValue<string>() is not { } device)
            throw new GranolaException($"Granola didn't start the sign-in ({r["error_description"] ?? r["error"]})");
        var uri = r["verification_uri"]?.GetValue<string>() ?? "https://mcp-auth.granola.ai/device";
        return new GranolaDeviceCode(device, r["user_code"]?.GetValue<string>() ?? "", uri,
            r["verification_uri_complete"]?.GetValue<string>() ?? uri,
            r["interval"]?.GetValue<int>() ?? 5, r["expires_in"]?.GetValue<int>() ?? 300);
    }

    /// <summary>Wait for the person to approve the code in the browser.</summary>
    public static async Task<GranolaTokens> WaitForApprovalAsync(string clientId, GranolaDeviceCode code, CancellationToken ct)
    {
        var interval = TimeSpan.FromSeconds(Math.Max(1, code.Interval));
        var deadline = DateTime.UtcNow.AddSeconds(code.ExpiresIn);
        while (DateTime.UtcNow < deadline)
        {
            await Task.Delay(interval, ct);
            var r = await PostFormAsync("token", new()
            {
                ["grant_type"] = "urn:ietf:params:oauth:grant-type:device_code", ["device_code"] = code.DeviceCode, ["client_id"] = clientId,
            }, ct);
            if (r["access_token"]?.GetValue<string>() is { } access) return new GranolaTokens(access, r["refresh_token"]?.GetValue<string>());
            switch (r["error"]?.GetValue<string>())
            {
                case "authorization_pending": continue;
                case "slow_down": interval += TimeSpan.FromSeconds(5); continue;
                case "access_denied": throw new GranolaException("the sign-in was declined in the browser");
                case "expired_token": throw new GranolaException("the code expired before it was approved");
                default: throw new GranolaException($"Granola's sign-in failed ({r["error_description"] ?? r["error"]})");
            }
        }
        throw new GranolaException("the code expired before it was approved");
    }

    public static async Task<GranolaTokens> RefreshAsync(GranolaLogin login, CancellationToken ct)
    {
        var r = await PostFormAsync("token", new()
        {
            ["grant_type"] = "refresh_token", ["refresh_token"] = login.RefreshToken, ["client_id"] = login.ClientId, ["resource"] = Resource,
        }, ct);
        if (r["access_token"]?.GetValue<string>() is { } access) return new GranolaTokens(access, r["refresh_token"]?.GetValue<string>());
        var error = r["error"]?.GetValue<string>();
        if (error is "invalid_grant" or "invalid_client" or "unauthorized_client")
            throw new GranolaSignedOutException("the Granola sign-in has expired or was revoked. Connect Granola again.");
        throw new GranolaException($"Granola's sign-in failed ({r["error_description"] ?? error})");
    }

    /// <summary>Best effort: tell Granola to forget this sign-in.</summary>
    public static async Task RevokeAsync(GranolaLogin login)
    {
        try
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(10));
            await PostFormAsync("revoke", new() { ["token"] = login.RefreshToken, ["token_type_hint"] = "refresh_token", ["client_id"] = login.ClientId }, cts.Token);
        }
        catch (Exception ex) when (ex is GranolaException or OperationCanceledException) { /* removed locally either way */ }
    }
}

/// <summary>A minimal MCP client (Streamable HTTP, JSON-RPC) for calling Granola's tools.</summary>
internal sealed class GranolaMcp(string accessToken)
{
    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(90) };
    private string? _session;
    private int _nextId;

    private async Task<JsonNode?> SendAsync(string method, JsonNode? args, bool notification, CancellationToken ct)
    {
        var body = new JsonObject { ["jsonrpc"] = "2.0", ["method"] = method };
        if (args is not null) body["params"] = args;
        var id = ++_nextId;
        if (!notification) body["id"] = id;
        using var req = new HttpRequestMessage(HttpMethod.Post, GranolaAuth.Resource)
        {
            Content = new StringContent(body.ToJsonString(), Encoding.UTF8, "application/json"),
        };
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", accessToken);
        req.Headers.Accept.ParseAdd("application/json");
        req.Headers.Accept.ParseAdd("text/event-stream");
        if (_session is not null) req.Headers.Add("Mcp-Session-Id", _session);
        if (_nextId > 1) req.Headers.Add("MCP-Protocol-Version", "2025-06-18");
        HttpResponseMessage res;
        try { res = await Http.SendAsync(req, ct); }
        catch (HttpRequestException ex) { throw new GranolaException($"couldn't reach Granola ({ex.Message})"); }
        catch (TaskCanceledException) when (!ct.IsCancellationRequested) { throw new GranolaException("Granola didn't answer in time"); }
        using (res)
        {
            if (res.Headers.TryGetValues("Mcp-Session-Id", out var s)) _session = s.FirstOrDefault() ?? _session;
            if (res.StatusCode == HttpStatusCode.Unauthorized) throw new GranolaSignedOutException("Granola didn't accept the sign-in. Connect Granola again.");
            if (res.StatusCode == HttpStatusCode.TooManyRequests) throw new GranolaRateLimitedException("Granola's hourly limit was reached");
            var text = await res.Content.ReadAsStringAsync(ct);
            if (!res.IsSuccessStatusCode) throw new GranolaException($"Granola answered {(int)res.StatusCode}");
            if (notification) return null;
            // A JSON reply, or server-sent events whose data lines carry the reply.
            var messages = res.Content.Headers.ContentType?.MediaType == "text/event-stream"
                ? text.Split('\n').Where(l => l.StartsWith("data:")).Select(l => l[5..].Trim()).Where(l => l.Length > 0)
                : [text];
            foreach (var m in messages.Reverse())
            {
                var node = JsonNode.Parse(m);
                if (node?["id"]?.GetValue<int>() != id) continue;
                if (node["error"] is { } err) throw new GranolaException($"Granola: {err["message"]}");
                return node["result"];
            }
            throw new GranolaException("Granola sent no reply");
        }
    }

    public async Task InitializeAsync(CancellationToken ct)
    {
        await SendAsync("initialize", new JsonObject
        {
            ["protocolVersion"] = "2025-06-18",
            ["capabilities"] = new JsonObject(),
            ["clientInfo"] = new JsonObject { ["name"] = "DayTask", ["version"] = MainForm.AppVersion },
        }, false, ct);
        await SendAsync("notifications/initialized", null, true, ct);
    }

    /// <summary>Call a tool and return its text. Tool errors become exceptions (rate limits their own kind).</summary>
    public async Task<string> CallToolAsync(string name, JsonObject arguments, CancellationToken ct)
    {
        var result = await SendAsync("tools/call", new JsonObject { ["name"] = name, ["arguments"] = arguments }, false, ct);
        var text = string.Join("\n", (result?["content"]?.AsArray() ?? [])
            .Where(c => c?["type"]?.GetValue<string>() == "text").Select(c => c!["text"]!.GetValue<string>()));
        if (result?["isError"]?.GetValue<bool>() == true)
        {
            if (Regex.IsMatch(text, @"rate[\s_-]?limit", RegexOptions.IgnoreCase))
                throw new GranolaRateLimitedException("Granola's hourly limit was reached");
            throw new GranolaException($"Granola: {(text.Length > 200 ? text[..200] + "…" : text)}");
        }
        return text;
    }
}

internal sealed record GranolaSyncResult(int Fetched, int Total, bool Limited);

/// <summary>Find meetings changed since the last sync, then read them, oldest change first.</summary>
internal static partial class GranolaSync
{
    // get_meetings reads at most 10 meetings a call. Granola's free plan allows 10 calls an hour.
    private const int ReadBatch = 10;

    [GeneratedRegex(@"<meeting\s[^>]*>", RegexOptions.IgnoreCase)] private static partial Regex MeetingTag();
    [GeneratedRegex(@"<meeting\s[^>]*>[\s\S]*?</meeting>", RegexOptions.IgnoreCase)] private static partial Regex MeetingBlock();
    [GeneratedRegex(@"<upcoming_meetings[\s\S]*?</upcoming_meetings>", RegexOptions.IgnoreCase)] private static partial Regex Upcoming();
    [GeneratedRegex(@"<pagination\s[^>]*>", RegexOptions.IgnoreCase)] private static partial Regex Pagination();

    private static string? Attr(string tag, string name)
    {
        var m = Regex.Match(tag, $@"\s{name}=""([^""]*)""");
        return m.Success ? WebUtility.HtmlDecode(m.Groups[1].Value) : null;
    }

    /// <summary>
    /// Sends each batch of get_meetings' &lt;meeting&gt; blocks to <paramref name="onBatch"/> (text, done, total),
    /// so a sync cut short by Granola's hourly limit still leaves the page with every change up to a point
    /// and the next sync carries on from there.
    /// </summary>
    public static async Task<GranolaSyncResult> RunAsync(GranolaMcp mcp, string? since, Func<string, int, int, Task> onBatch, CancellationToken ct)
    {
        // 1. Which meetings changed. Without from/to dates, updated_after covers all the history the plan allows.
        var changed = new Dictionary<string, DateTimeOffset>();
        string? cursor = null;
        do
        {
            var args = new JsonObject { ["updated_after"] = since ?? "2000-01-01T00:00:00Z", ["limit"] = 100, ["max_participants"] = 0 };
            if (cursor is not null) args = new JsonObject { ["cursor"] = cursor };
            var text = Upcoming().Replace(await mcp.CallToolAsync("search_meetings", args, ct), "");
            foreach (Match m in MeetingTag().Matches(text))
            {
                var id = Attr(m.Value, "id");
                if (id is null || !id.StartsWith("not_", StringComparison.OrdinalIgnoreCase)) continue;
                DateTimeOffset.TryParse(Attr(m.Value, "updated_at") ?? Attr(m.Value, "created_at"), out var updated);
                changed[id] = updated;
            }
            var page = Pagination().Match(text);
            cursor = page.Success && Attr(page.Value, "has_more") == "true" ? Attr(page.Value, "next_cursor") : null;
        } while (!string.IsNullOrEmpty(cursor));

        var ordered = changed.OrderBy(c => c.Value).Select(c => c.Key).ToList();
        if (ordered.Count == 0) { await onBatch("", 0, 0); return new GranolaSyncResult(0, 0, false); }

        // 2. Read them. Meetings that don't fit in one reply are listed as omitted and read in the next call.
        var done = 0;
        foreach (var chunk in ordered.Chunk(ReadBatch))
        {
            var blocks = new Dictionary<string, string>();
            var wanted = chunk.ToList();
            try
            {
                while (wanted.Count > 0)
                {
                    var text = await mcp.CallToolAsync("get_meetings", new JsonObject
                    {
                        ["meeting_ids"] = new JsonArray(wanted.Select(id => (JsonNode)id).ToArray()), ["attachments"] = "none",
                    }, ct);
                    var before = blocks.Count;
                    foreach (Match m in MeetingBlock().Matches(text))
                        if (Attr(MeetingTag().Match(m.Value).Value, "id") is { } id) blocks[id] = m.Value;
                    if (blocks.Count == before) break; // nothing more comes back for the rest: inaccessible or gone
                    wanted = wanted.Where(id => !blocks.ContainsKey(id)).ToList();
                }
            }
            catch (GranolaRateLimitedException)
            {
                // Keep the changes up to the first one not read yet, so the next sync resumes after them.
                var kept = chunk.TakeWhile(blocks.ContainsKey).ToList();
                done += kept.Count;
                await onBatch(string.Join("\n", kept.Select(id => blocks[id])), done, ordered.Count);
                return new GranolaSyncResult(done, ordered.Count, true);
            }
            done += chunk.Length;
            await onBatch(string.Join("\n", chunk.Where(blocks.ContainsKey).Select(id => blocks[id])), done, ordered.Count);
        }
        return new GranolaSyncResult(done, ordered.Count, false);
    }
}

/// <summary>Connect DayTask to Granola (device-code sign-in), or see the connection and disconnect.</summary>
internal sealed class GranolaSignInForm : Form
{
    private readonly DesktopState _state;
    private readonly Label _text = new() { AutoSize = true, MaximumSize = new Size(440, 0) };
    private readonly Label _code = new() { AutoSize = true, Font = new Font(FontFamily.GenericMonospace, 20, FontStyle.Bold), Padding = new Padding(0, 8, 0, 8) };
    private readonly LinkLabel _link = new() { AutoSize = true, MaximumSize = new Size(440, 0) };
    private readonly Label _status = new() { AutoSize = true, MaximumSize = new Size(440, 0), ForeColor = SystemColors.GrayText, Padding = new Padding(0, 6, 0, 6) };
    private readonly Button _primary = new() { AutoSize = true };
    private readonly Button _close = new() { Text = "Close", AutoSize = true, DialogResult = DialogResult.Cancel };
    private readonly CancellationTokenSource _cts = new();
    private string? _openUrl;

    public GranolaSignInForm(DesktopState state)
    {
        _state = state;
        Text = "Granola";
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = MinimizeBox = false;
        ShowInTaskbar = false;
        StartPosition = FormStartPosition.CenterParent;
        AutoSize = true;
        AutoSizeMode = AutoSizeMode.GrowAndShrink;
        Padding = new Padding(14);
        CancelButton = _close;

        var buttons = new FlowLayoutPanel { FlowDirection = FlowDirection.RightToLeft, AutoSize = true, Dock = DockStyle.Fill, WrapContents = false };
        buttons.Controls.Add(_close);
        buttons.Controls.Add(_primary);
        var layout = new TableLayoutPanel { ColumnCount = 1, AutoSize = true, Dock = DockStyle.Fill };
        foreach (Control c in new Control[] { _text, _code, _link, _status, buttons }) layout.Controls.Add(c);
        Controls.Add(layout);

        _link.LinkClicked += (_, _) => { if (_openUrl is not null) OpenBrowser(_openUrl); };
        FormClosed += (_, _) => _cts.Cancel();

        if (GranolaLoginStore.Load() is { } login) ShowConnected(login);
        else ShowStart();
    }

    private static void OpenBrowser(string url)
    {
        try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); } catch (Exception) { /* the link is on screen */ }
    }

    private void ShowConnected(GranolaLogin login)
    {
        _text.Text = $"DayTask is connected to Granola{(login.Email is null ? "" : $" as {login.Email}")}." +
                     (login.Plan == "free" ? "\n\nGranola's free plan shares the last 30 days of meetings, and up to 10 reads an hour, so a long backlog arrives over a few syncs." : "");
        _code.Visible = _link.Visible = false;
        _status.Text = "New enhanced notes are fetched when DayTask opens and every 15 minutes.";
        _primary.Text = "Disconnect";
        _primary.Click += async (_, _) =>
        {
            _primary.Enabled = false;
            await GranolaAuth.RevokeAsync(login);
            GranolaLoginStore.Remove();
            DialogResult = DialogResult.OK;
        };
    }

    private void ShowStart()
    {
        _text.Text = "Connect DayTask to Granola so your enhanced notes appear on the Notes tab. You'll approve DayTask once in your browser; it works with every Granola plan.";
        _code.Visible = _link.Visible = false;
        _status.Text = "";
        _primary.Text = "Connect";
        _primary.Click += async (_, _) => await SignInAsync();
        AcceptButton = _primary;
    }

    private async Task SignInAsync()
    {
        _primary.Enabled = false;
        _status.ForeColor = SystemColors.GrayText;
        _status.Text = "Starting the sign-in…";
        try
        {
            var ct = _cts.Token;
            var clientId = _state.GranolaClientId;
            if (string.IsNullOrEmpty(clientId))
            {
                clientId = await GranolaAuth.RegisterAsync(ct);
                _state.GranolaClientId = clientId; // not a secret: identifies the app, not you
                _state.Save();
            }
            var code = await GranolaAuth.StartDeviceSignInAsync(clientId, ct);
            _text.Text = "Approve DayTask in your browser. Check that Granola shows this code:";
            _code.Text = code.UserCode;
            _code.Visible = true;
            _openUrl = code.VerificationUriComplete;
            _link.Text = $"Browser didn't open? Go to {code.VerificationUri} and enter the code.";
            _link.LinkArea = new LinkArea(_link.Text.IndexOf(code.VerificationUri, StringComparison.Ordinal), code.VerificationUri.Length);
            _link.Visible = true;
            _status.Text = "Waiting for you to approve…";
            OpenBrowser(code.VerificationUriComplete);

            var tokens = await GranolaAuth.WaitForApprovalAsync(clientId, code, ct);
            if (string.IsNullOrEmpty(tokens.RefreshToken)) throw new GranolaException("Granola didn't allow DayTask to stay signed in");
            _status.Text = "Connected. Checking your Granola account…";
            string? email = null, plan = null;
            try
            {
                var mcp = new GranolaMcp(tokens.AccessToken);
                await mcp.InitializeAsync(ct);
                var info = JsonNode.Parse(await mcp.CallToolAsync("get_account_info", new JsonObject(), ct));
                email = info?["email"]?.GetValue<string>();
                plan = info?["mcp_plan"]?.GetValue<string>();
            }
            catch (Exception ex) when (ex is GranolaException or JsonException) { /* only for display */ }
            GranolaLoginStore.Save(new GranolaLogin(clientId, tokens.RefreshToken, email, plan));
            DialogResult = DialogResult.OK;
        }
        catch (OperationCanceledException) { /* window closed */ }
        catch (Exception ex) when (ex is GranolaException or IOException or CryptographicException)
        {
            if (IsDisposed) return;
            _status.ForeColor = Color.Firebrick;
            _status.Text = $"Not connected: {ex.Message}.";
            _code.Visible = _link.Visible = false;
            _primary.Text = "Try again";
            _primary.Enabled = true;
        }
    }
}
