using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Threading;
using System.Threading.Tasks;
using KitveiHakodesh.Core.Notebooks;

namespace KitveiHakodesh.Core.GoogleDrive;

/// <summary>One file or folder in Drive, as a listing returns it.</summary>
public sealed class GoogleDriveItem
{
    [JsonPropertyName("id")] public string Id { get; set; } = "";
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("mimeType")] public string MimeType { get; set; } = "";
    [JsonPropertyName("md5Checksum")] public string? Md5 { get; set; }
    [JsonPropertyName("trashed")] public bool Trashed { get; set; }
    [JsonPropertyName("parents")] public List<string>? Parents { get; set; }
    public bool IsFolder => MimeType == GoogleDriveBackupTarget.FolderMimeType;
}

/// <summary>
/// The notebook backup in the user's Google Drive (REST v3 over HttpClient: Google's .NET library leans on reflection,
/// which native AOT does not allow). Uploads are "resumable" sessions sent whole: one shape for every size. A call that
/// meets a rate limit, a server error or a dropped connection is tried again after 1, 2, 4, 8, 16 s (+ up to 1 s at
/// random; Google's Retry-After wins), as rclone's Drive pacer does. A file or folder gone or in the trash throws
/// <see cref="NotebookBackupRemoteMissingException"/>.
/// </summary>
public sealed class GoogleDriveBackupTarget : INotebookBackupTarget
{
    public const string FolderMimeType = "application/vnd.google-apps.folder";
    private const string DocxMimeType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    private const string Api = "https://www.googleapis.com/drive/v3/files";
    private const string UploadApi = "https://www.googleapis.com/upload/drive/v3/files";
    private const int Tries = 6;

    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromMinutes(10) };

    public async Task<string> EnsureFolderAsync(string? parentId, string name, CancellationToken cancel)
    {
        string parent = parentId ?? "root";
        if (parentId is not null) await NotTrashedAsync(parentId, cancel).ConfigureAwait(false);
        string query = $"'{Escape(parent)}' in parents and name = '{Escape(name)}' and mimeType = '{FolderMimeType}' and trashed = false";
        var found = await ListAsync(query, cancel).ConfigureAwait(false);
        if (found.Count > 0) return found[0].Id;
        string body = JsonSerializer.Serialize(new GoogleDriveNewItem { Name = name, MimeType = FolderMimeType, Parents = [parent] }, GoogleDriveJsonContext.Default.GoogleDriveNewItem);
        var made = await SendJsonAsync(() => new HttpRequestMessage(HttpMethod.Post, Api + "?fields=id") { Content = Json(body) }, parentId, cancel).ConfigureAwait(false);
        return made.Id;
    }

    public async Task<string> UploadNewAsync(string parentId, string name, string localPath, CancellationToken cancel)
    {
        await NotTrashedAsync(parentId, cancel).ConfigureAwait(false);
        string body = JsonSerializer.Serialize(new GoogleDriveNewItem { Name = name, Parents = [parentId] }, GoogleDriveJsonContext.Default.GoogleDriveNewItem);
        var made = await UploadAsync(HttpMethod.Post, UploadApi + "?uploadType=resumable&fields=id", body, localPath, parentId, cancel).ConfigureAwait(false);
        return made.Id;
    }

    public async Task UpdateContentAsync(string fileId, string localPath, CancellationToken cancel)
    {
        await NotTrashedAsync(fileId, cancel).ConfigureAwait(false);
        await UploadAsync(HttpMethod.Patch, $"{UploadApi}/{Uri.EscapeDataString(fileId)}?uploadType=resumable&fields=id", "{}", localPath, fileId, cancel).ConfigureAwait(false);
    }

    public async Task MoveAsync(string fileId, string newParentId, string newName, CancellationToken cancel)
    {
        var item = await GetAsync(fileId, cancel).ConfigureAwait(false);
        if (item.Trashed) throw new NotebookBackupRemoteMissingException(fileId);
        await NotTrashedAsync(newParentId, cancel).ConfigureAwait(false);
        string remove = string.Join(",", item.Parents ?? []);
        string url = $"{Api}/{Uri.EscapeDataString(fileId)}?fields=id&addParents={Uri.EscapeDataString(newParentId)}&removeParents={Uri.EscapeDataString(remove)}";
        string body = JsonSerializer.Serialize(new GoogleDriveNewItem { Name = newName }, GoogleDriveJsonContext.Default.GoogleDriveNewItem);
        await SendJsonAsync(() => new HttpRequestMessage(HttpMethod.Patch, url) { Content = Json(body) }, fileId, cancel).ConfigureAwait(false);
    }

    /// <summary>The folders and files directly in <paramref name="folderId"/> (null: the top of My Drive), not trashed.</summary>
    public Task<List<GoogleDriveItem>> ChildrenAsync(string? folderId, CancellationToken cancel) =>
        ListAsync($"'{Escape(folderId ?? "root")}' in parents and trashed = false", cancel);

    /// <summary>Downloads file <paramref name="fileId"/> to <paramref name="localPath"/> (written beside it and moved in).</summary>
    public async Task DownloadAsync(string fileId, string localPath, CancellationToken cancel)
    {
        string temporary = localPath + ".downloading";
        try
        {
            await RetryAsync(async () =>
            {
                using var request = new HttpRequestMessage(HttpMethod.Get, $"{Api}/{Uri.EscapeDataString(fileId)}?alt=media");
                using var response = await AuthorizedSendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancel).ConfigureAwait(false);
                await ThrowOnFailureAsync(response, fileId, cancel).ConfigureAwait(false);
                await using (var file = new FileStream(temporary, FileMode.Create, FileAccess.Write, FileShare.None))
                    await response.Content.CopyToAsync(file, cancel).ConfigureAwait(false);
                return true;
            }, cancel).ConfigureAwait(false);
            File.Move(temporary, localPath, overwrite: false);
        }
        finally
        {
            try { if (File.Exists(temporary)) File.Delete(temporary); } catch (IOException) { /* held: left for the user */ }
        }
    }

    // ── calls ──

    private async Task NotTrashedAsync(string id, CancellationToken cancel)
    {
        if ((await GetAsync(id, cancel).ConfigureAwait(false)).Trashed) throw new NotebookBackupRemoteMissingException(id);
    }

    private Task<GoogleDriveItem> GetAsync(string id, CancellationToken cancel) =>
        SendJsonAsync(() => new HttpRequestMessage(HttpMethod.Get, $"{Api}/{Uri.EscapeDataString(id)}?fields=id,name,mimeType,trashed,parents"), id, cancel);

    private async Task<List<GoogleDriveItem>> ListAsync(string query, CancellationToken cancel)
    {
        var items = new List<GoogleDriveItem>();
        string? page = null;
        do
        {
            string url = $"{Api}?pageSize=1000&spaces=drive&fields=nextPageToken,files(id,name,mimeType,md5Checksum,trashed,parents)&q={Uri.EscapeDataString(query)}"
                         + (page is null ? "" : "&pageToken=" + Uri.EscapeDataString(page));
            string json = await SendAsync(() => new HttpRequestMessage(HttpMethod.Get, url), null, cancel).ConfigureAwait(false);
            var list = JsonSerializer.Deserialize(json, GoogleDriveJsonContext.Default.GoogleDriveList) ?? new GoogleDriveList();
            items.AddRange(list.Files ?? []);
            page = list.NextPageToken;
        } while (page is not null);
        return items;
    }

    /// <summary>
    /// A resumable session (metadata), then the whole file in one PUT. A PUT whose answer was lost (dropped connection,
    /// server error, timeout) may still have landed: the SAME session is asked first (Content-Range bytes */N) and the
    /// file sent again there only when Drive says it is not complete - a new session would make a second copy.
    /// </summary>
    private async Task<GoogleDriveItem> UploadAsync(HttpMethod method, string url, string metadata, string localPath, string? missingId, CancellationToken cancel)
    {
        byte[] bytes = await ReadSharedAsync(localPath, cancel).ConfigureAwait(false);
        string length = bytes.Length.ToString(System.Globalization.CultureInfo.InvariantCulture);
        Uri session = await RetryAsync(async () =>
        {
            using var begin = new HttpRequestMessage(method, url) { Content = Json(metadata) };
            begin.Headers.Add("X-Upload-Content-Type", DocxMimeType);
            begin.Headers.Add("X-Upload-Content-Length", length);
            using var started = await AuthorizedSendAsync(begin, HttpCompletionOption.ResponseContentRead, cancel).ConfigureAwait(false);
            await ThrowOnFailureAsync(started, missingId, cancel).ConfigureAwait(false);
            return started.Headers.Location ?? throw new HttpRequestException("Drive gave no upload address.");
        }, cancel).ConfigureAwait(false);

        bool askFirst = false;
        return await RetryAsync(async () =>
        {
            if (askFirst)
            {
                using var ask = new HttpRequestMessage(HttpMethod.Put, session) { Content = new ByteArrayContent([]) };
                ask.Content.Headers.Add("Content-Range", $"bytes */{length}");
                using var state = await AuthorizedSendAsync(ask, HttpCompletionOption.ResponseContentRead, cancel).ConfigureAwait(false);
                if (state.IsSuccessStatusCode)   // the lost PUT did land
                    return JsonSerializer.Deserialize(await state.Content.ReadAsStringAsync(cancel).ConfigureAwait(false), GoogleDriveJsonContext.Default.GoogleDriveItem)!;
                if ((int)state.StatusCode != 308) await ThrowOnFailureAsync(state, missingId, cancel).ConfigureAwait(false);
            }
            askFirst = true;
            using var put = new HttpRequestMessage(HttpMethod.Put, session) { Content = new ByteArrayContent(bytes) };
            put.Content.Headers.ContentType = new MediaTypeHeaderValue(DocxMimeType);
            using var done = await AuthorizedSendAsync(put, HttpCompletionOption.ResponseContentRead, cancel).ConfigureAwait(false);
            await ThrowOnFailureAsync(done, missingId, cancel).ConfigureAwait(false);
            return JsonSerializer.Deserialize(await done.Content.ReadAsStringAsync(cancel).ConfigureAwait(false), GoogleDriveJsonContext.Default.GoogleDriveItem)!;
        }, cancel).ConfigureAwait(false);
    }

    private async Task<GoogleDriveItem> SendJsonAsync(Func<HttpRequestMessage> make, string? missingId, CancellationToken cancel) =>
        JsonSerializer.Deserialize(await SendAsync(make, missingId, cancel).ConfigureAwait(false), GoogleDriveJsonContext.Default.GoogleDriveItem)!;

    private Task<string> SendAsync(Func<HttpRequestMessage> make, string? missingId, CancellationToken cancel) =>
        RetryAsync(async () =>
        {
            using var request = make();
            using var response = await AuthorizedSendAsync(request, HttpCompletionOption.ResponseContentRead, cancel).ConfigureAwait(false);
            await ThrowOnFailureAsync(response, missingId, cancel).ConfigureAwait(false);
            return await response.Content.ReadAsStringAsync(cancel).ConfigureAwait(false);
        }, cancel);

    /// <summary>Sends with the access token; a 401 renews the token once and sends again.</summary>
    private static async Task<HttpResponseMessage> AuthorizedSendAsync(HttpRequestMessage request, HttpCompletionOption completion, CancellationToken cancel)
    {
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", await GoogleDriveSignIn.AccessTokenAsync(cancel).ConfigureAwait(false));
        var response = await Http.SendAsync(request, completion, cancel).ConfigureAwait(false);
        if (response.StatusCode != HttpStatusCode.Unauthorized) return response;
        response.Dispose();
        var again = await CloneAsync(request).ConfigureAwait(false);
        again.Headers.Authorization = new AuthenticationHeaderValue("Bearer", await GoogleDriveSignIn.AccessTokenAsync(cancel, forceRenew: true).ConfigureAwait(false));
        return await Http.SendAsync(again, completion, cancel).ConfigureAwait(false);
    }

    private static async Task<HttpRequestMessage> CloneAsync(HttpRequestMessage request)
    {
        var copy = new HttpRequestMessage(request.Method, request.RequestUri);
        foreach (var header in request.Headers) copy.Headers.TryAddWithoutValidation(header.Key, header.Value);
        if (request.Content is not null)
        {
            copy.Content = new ByteArrayContent(await request.Content.ReadAsByteArrayAsync().ConfigureAwait(false));
            foreach (var header in request.Content.Headers) copy.Content.Headers.TryAddWithoutValidation(header.Key, header.Value);
        }
        return copy;
    }

    private static async Task ThrowOnFailureAsync(HttpResponseMessage response, string? missingId, CancellationToken cancel)
    {
        if (response.IsSuccessStatusCode) return;
        string body = await response.Content.ReadAsStringAsync(cancel).ConfigureAwait(false);
        int status = (int)response.StatusCode;
        if (status == 404 && missingId is not null) throw new NotebookBackupRemoteMissingException(missingId);
        if (status == 401) throw new GoogleDriveSignedOutException();
        bool rateLimited = status == 429 || (status == 403 && (body.Contains("rateLimitExceeded", StringComparison.Ordinal) || body.Contains("userRateLimitExceeded", StringComparison.Ordinal)));
        throw new GoogleDriveCallException(status, rateLimited || status >= 500, response.Headers.RetryAfter?.Delta, $"Drive answered {status}: {Shorten(body)}");
    }

    private static async Task<T> RetryAsync<T>(Func<Task<T>> call, CancellationToken cancel)
    {
        for (int attempt = 1; ; attempt++)
        {
            TimeSpan? wait;
            try { return await call().ConfigureAwait(false); }
            catch (GoogleDriveCallException ex) when (ex.Retry && attempt < Tries) { wait = ex.RetryAfter; }
            catch (HttpRequestException) when (attempt < Tries) { wait = null; }
            catch (TaskCanceledException) when (!cancel.IsCancellationRequested && attempt < Tries) { wait = null; }   // HttpClient's timeout
            TimeSpan backoff = TimeSpan.FromSeconds(1 << Math.Min(attempt - 1, 4)) + TimeSpan.FromMilliseconds(Random.Shared.Next(1000));
            await Task.Delay(wait is { } after && after > backoff ? after : backoff, cancel).ConfigureAwait(false);
        }
    }

    /// <summary>The notebook's bytes, read while Word or the editor may hold it open.</summary>
    private static async Task<byte[]> ReadSharedAsync(string path, CancellationToken cancel)
    {
        await using var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        var bytes = new byte[file.Length];
        await file.ReadExactlyAsync(bytes, cancel).ConfigureAwait(false);
        return bytes;
    }

    private static StringContent Json(string body) => new(body, Encoding.UTF8, "application/json");
    private static string Escape(string value) => value.Replace("\\", "\\\\", StringComparison.Ordinal).Replace("'", "\\'", StringComparison.Ordinal);
    private static string Shorten(string text) => text.Length > 300 ? text[..300] : text;
}

/// <summary>A Drive call that failed; <see cref="Retry"/>: worth trying again (rate limit, server error).</summary>
public sealed class GoogleDriveCallException(int status, bool retry, TimeSpan? retryAfter, string message) : HttpRequestException(message)
{
    public int Status { get; } = status;
    public bool Retry { get; } = retry;
    public TimeSpan? RetryAfter { get; } = retryAfter;
}

internal sealed class GoogleDriveNewItem
{
    [JsonPropertyName("name")] public string? Name { get; set; }
    [JsonPropertyName("mimeType"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] public string? MimeType { get; set; }
    [JsonPropertyName("parents"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] public List<string>? Parents { get; set; }
}

internal sealed class GoogleDriveList
{
    [JsonPropertyName("files")] public List<GoogleDriveItem>? Files { get; set; }
    [JsonPropertyName("nextPageToken")] public string? NextPageToken { get; set; }
}

[JsonSerializable(typeof(GoogleDriveItem))]
[JsonSerializable(typeof(GoogleDriveList))]
[JsonSerializable(typeof(GoogleDriveNewItem))]
internal sealed partial class GoogleDriveJsonContext : JsonSerializerContext;
