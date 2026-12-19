using System;
using System.Collections.Generic;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Threading;
using System.Threading.Tasks;

namespace KitveiHakodesh.Core.GoogleDrive;

/// <summary>
/// Google sign-in for an installed app (OAuth 2 with PKCE, Google's "loopback" flow, as rclone does it): the page opens
/// the returned address in the user's own browser; Google sends the browser back to a one-time listener on 127.0.0.1;
/// its code is exchanged for tokens, kept by <see cref="GoogleDriveTokenStore"/>. A random "state" ties the answer to
/// this sign-in, so no other web page can feed the listener a code. The listener waits 10 minutes at most.
/// </summary>
public static class GoogleDriveSignIn
{
    private const string AuthUrl = "https://accounts.google.com/o/oauth2/v2/auth";
    private const string TokenUrl = "https://oauth2.googleapis.com/token";
    private const string RevokeUrl = "https://oauth2.googleapis.com/revoke";
    private static readonly TimeSpan WaitForBrowser = TimeSpan.FromMinutes(10);

    internal static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(60) };
    private static readonly SemaphoreSlim TokenLock = new(1, 1);
    private static CancellationTokenSource? _waiting;

    public static bool IsConfigured => GoogleDriveClientConfig.ClientId.Length > 0;
    public static bool IsSignedIn => GoogleDriveTokenStore.Load() is { RefreshToken.Length: > 0 };

    /// <summary>True while a sign-in waits for the browser.</summary>
    public static bool IsWaiting => _waiting is { IsCancellationRequested: false };

    /// <summary>The last sign-in's failure (cleared by the next start), or null.</summary>
    public static string? LastError { get; private set; }

    /// <summary>Starts a sign-in: returns the address the user's browser opens. An earlier waiting sign-in is dropped.</summary>
    public static string Start()
    {
        if (!IsConfigured) throw new InvalidOperationException("Google Drive backup is not set up in this version.");
        _waiting?.Cancel();
        LastError = null;

        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        string redirect = $"http://127.0.0.1:{((IPEndPoint)listener.LocalEndpoint).Port}/";
        string state = Base64Url(RandomNumberGenerator.GetBytes(32));
        string verifier = Base64Url(RandomNumberGenerator.GetBytes(48));
        string challenge = Base64Url(SHA256.HashData(Encoding.ASCII.GetBytes(verifier)));

        var waiting = new CancellationTokenSource(WaitForBrowser);
        _waiting = waiting;
        _ = Task.Run(() => WaitForAnswerAsync(listener, redirect, state, verifier, waiting));

        return AuthUrl + "?" + Query(new()
        {
            ["client_id"] = GoogleDriveClientConfig.ClientId,
            ["redirect_uri"] = redirect,
            ["response_type"] = "code",
            ["scope"] = GoogleDriveClientConfig.Scope,
            ["code_challenge"] = challenge,
            ["code_challenge_method"] = "S256",
            ["state"] = state,
            ["access_type"] = "offline",
            ["prompt"] = "consent",   // always a refresh token, also when the user signed in before
        });
    }

    public static void CancelWaiting() => _waiting?.Cancel();

    /// <summary>Signs out: the token is revoked at Google (when reachable) and deleted here. The backup in Drive stays.</summary>
    public static async Task SignOutAsync(CancellationToken cancel)
    {
        var token = GoogleDriveTokenStore.Load();
        GoogleDriveTokenStore.Delete();
        if (token is null) return;
        try
        {
            using var response = await Http.PostAsync(RevokeUrl, new FormUrlEncodedContent(new Dictionary<string, string> { ["token"] = token.RefreshToken }), cancel).ConfigureAwait(false);
        }
        catch (HttpRequestException) { /* offline: the token is gone from this computer; Google drops unused ones */ }
    }

    /// <summary>A valid access token, renewed when it ends within a minute. Throws <see cref="GoogleDriveSignedOutException"/>
    /// when there is no sign-in or Google no longer accepts it (the user removed the app's access).</summary>
    public static async Task<string> AccessTokenAsync(CancellationToken cancel, bool forceRenew = false)
    {
        await TokenLock.WaitAsync(cancel).ConfigureAwait(false);
        try
        {
            var token = GoogleDriveTokenStore.Load() ?? throw new GoogleDriveSignedOutException();
            if (!forceRenew && token.AccessToken.Length > 0 && token.AccessTokenExpires > DateTimeOffset.UtcNow.AddMinutes(1))
                return token.AccessToken;
            var answer = await PostTokenAsync(new()
            {
                ["client_id"] = GoogleDriveClientConfig.ClientId,
                ["client_secret"] = GoogleDriveClientConfig.ClientSecret,
                ["refresh_token"] = token.RefreshToken,
                ["grant_type"] = "refresh_token",
            }, cancel).ConfigureAwait(false);
            if (answer.Error == "invalid_grant") { GoogleDriveTokenStore.Delete(); throw new GoogleDriveSignedOutException(); }
            if (answer.AccessToken is null) throw new HttpRequestException("Google did not renew the sign-in: " + answer.Error);
            token.AccessToken = answer.AccessToken;
            token.AccessTokenExpires = DateTimeOffset.UtcNow.AddSeconds(answer.ExpiresIn);
            GoogleDriveTokenStore.Save(token);
            return token.AccessToken;
        }
        finally { TokenLock.Release(); }
    }

    private static async Task WaitForAnswerAsync(TcpListener listener, string redirect, string state, string verifier, CancellationTokenSource waiting)
    {
        try
        {
            while (true)
            {
                using var client = await listener.AcceptTcpClientAsync(waiting.Token).ConfigureAwait(false);
                using var stream = client.GetStream();
                // One connection may not hold the listener: 5 s to send its request line.
                using var perConnection = CancellationTokenSource.CreateLinkedTokenSource(waiting.Token);
                perConnection.CancelAfter(TimeSpan.FromSeconds(5));
                string? requestLine;
                Dictionary<string, string> form;
                try
                {
                    requestLine = await ReadRequestLineAsync(stream, perConnection.Token).ConfigureAwait(false);
                    form = ParseQuery(requestLine);
                }
                catch (Exception ex) when (ex is OperationCanceledException or UriFormatException or ArgumentException or IOException)
                {
                    if (waiting.IsCancellationRequested) throw;
                    continue;   // a slow or malformed local request: the sign-in goes on waiting for Google
                }
                // Anything else (a favicon request, a page probing the port) is answered and ignored.
                if (!form.TryGetValue("state", out var gotState) || gotState != state)
                {
                    await ReplyAsync(stream, 404, "", waiting.Token).ConfigureAwait(false);
                    continue;
                }
                if (form.TryGetValue("error", out var error) || !form.TryGetValue("code", out var code))
                {
                    LastError = error == "access_denied" ? "denied" : "Google: " + (error ?? "no code");
                    await ReplyAsync(stream, 200, Page(false), waiting.Token).ConfigureAwait(false);
                    return;
                }
                var answer = await PostTokenAsync(new()
                {
                    ["client_id"] = GoogleDriveClientConfig.ClientId,
                    ["client_secret"] = GoogleDriveClientConfig.ClientSecret,
                    ["code"] = code,
                    ["code_verifier"] = verifier,
                    ["redirect_uri"] = redirect,
                    ["grant_type"] = "authorization_code",
                }, waiting.Token).ConfigureAwait(false);
                bool ok = answer.RefreshToken is { Length: > 0 } && answer.AccessToken is not null;
                if (ok)
                    GoogleDriveTokenStore.Save(new GoogleDriveToken
                    {
                        RefreshToken = answer.RefreshToken!, AccessToken = answer.AccessToken!,
                        AccessTokenExpires = DateTimeOffset.UtcNow.AddSeconds(answer.ExpiresIn),
                    });
                else LastError = "Google: " + (answer.Error ?? "no sign-in returned");
                await ReplyAsync(stream, 200, Page(ok), waiting.Token).ConfigureAwait(false);
                return;
            }
        }
        catch (OperationCanceledException) { /* timed out, or a newer sign-in started */ }
        catch (Exception ex)
        {
            // Any failure (network, DPAPI saving the token, the disk) ends the sign-in visibly: the page shows LastError.
            LastError = ex.Message;
            Console.Error.WriteLine("[GoogleDriveSignIn] sign-in failed: " + ex);
        }
        finally
        {
            listener.Stop();
            waiting.Cancel();
        }
    }

    private static async Task<GoogleTokenAnswer> PostTokenAsync(Dictionary<string, string> form, CancellationToken cancel)
    {
        using var response = await Http.PostAsync(TokenUrl, new FormUrlEncodedContent(form), cancel).ConfigureAwait(false);
        string body = await response.Content.ReadAsStringAsync(cancel).ConfigureAwait(false);
        try { return JsonSerializer.Deserialize(body, GoogleDriveSignInJsonContext.Default.GoogleTokenAnswer) ?? new GoogleTokenAnswer(); }
        catch (JsonException) { return new GoogleTokenAnswer { Error = $"HTTP {(int)response.StatusCode}" }; }
    }

    private static async Task<string?> ReadRequestLineAsync(System.IO.Stream stream, CancellationToken cancel)
    {
        var bytes = new List<byte>();
        var buffer = new byte[1];
        while (bytes.Count < 8192 && await stream.ReadAsync(buffer, cancel).ConfigureAwait(false) == 1)
        {
            if (buffer[0] == '\n') break;
            bytes.Add(buffer[0]);
        }
        return Encoding.ASCII.GetString(bytes.ToArray()).TrimEnd('\r');
    }

    private static Dictionary<string, string> ParseQuery(string? requestLine)
    {
        var result = new Dictionary<string, string>(StringComparer.Ordinal);
        // "GET /?state=..&code=.. HTTP/1.1"
        string[] parts = (requestLine ?? "").Split(' ');
        if (parts.Length < 2 || parts[0] != "GET") return result;
        int question = parts[1].IndexOf('?');
        if (question < 0) return result;
        foreach (string pair in parts[1][(question + 1)..].Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            int equals = pair.IndexOf('=');
            if (equals > 0) result[Uri.UnescapeDataString(pair[..equals])] = Uri.UnescapeDataString(pair[(equals + 1)..].Replace('+', ' '));
        }
        return result;
    }

    private static async Task ReplyAsync(System.IO.Stream stream, int status, string html, CancellationToken cancel)
    {
        byte[] body = Encoding.UTF8.GetBytes(html);
        byte[] head = Encoding.ASCII.GetBytes($"HTTP/1.1 {status} {(status == 200 ? "OK" : "Not Found")}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {body.Length}\r\nConnection: close\r\n\r\n");
        await stream.WriteAsync(head, cancel).ConfigureAwait(false);
        await stream.WriteAsync(body, cancel).ConfigureAwait(false);
    }

    /// <summary>The page the browser shows after Google: Hebrew, the app's users read Hebrew.</summary>
    private static string Page(bool ok) =>
        "<!DOCTYPE html><html dir=\"rtl\" lang=\"he\"><meta charset=\"utf-8\"><title>KleiKodesh</title>"
        + "<body style=\"font-family:Segoe UI,Arial;text-align:center;margin-top:20vh;font-size:20px\">"
        + (ok ? "החיבור ל-Google Drive הצליח. אפשר לסגור את הלשונית ולחזור לתוכנה."
              : "החיבור ל-Google Drive לא הושלם. אפשר לסגור את הלשונית ולנסות שוב מההגדרות בתוכנה.")
        + "</body></html>";

    private static string Query(Dictionary<string, string> values)
    {
        var builder = new StringBuilder();
        foreach (var (key, value) in values)
            builder.Append(builder.Length == 0 ? "" : "&").Append(Uri.EscapeDataString(key)).Append('=').Append(Uri.EscapeDataString(value));
        return builder.ToString();
    }

    private static string Base64Url(byte[] bytes) => Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');
}

/// <summary>No Google sign-in, or Google no longer accepts it: the user must connect again.</summary>
public sealed class GoogleDriveSignedOutException() : Exception("Not signed in to Google Drive.");

internal sealed class GoogleTokenAnswer
{
    [JsonPropertyName("access_token")] public string? AccessToken { get; set; }
    [JsonPropertyName("refresh_token")] public string? RefreshToken { get; set; }
    [JsonPropertyName("expires_in")] public long ExpiresIn { get; set; }
    [JsonPropertyName("error")] public string? Error { get; set; }
}

[JsonSerializable(typeof(GoogleTokenAnswer))]
internal sealed partial class GoogleDriveSignInJsonContext : JsonSerializerContext;
