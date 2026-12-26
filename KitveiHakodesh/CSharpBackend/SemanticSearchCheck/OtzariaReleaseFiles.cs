using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json.Nodes;

/// <summary>
/// GitHub for the check of Otzaria's real vectors (semantic-search-check.yml, job otzaria-vectors): everything goes to
/// GitHub itself, but a release file CI already holds is answered from its folder (as GitHub does, ranges included), API
/// calls carry the runner's token, and a catalog that still names the releases' earlier prefix is given as its next
/// revision, with the prefix the new releases have. The app and the engine do the rest as they do for a user.
/// </summary>
sealed class OtzariaReleaseFiles(string folder, string prefix, string? token) : DelegatingHandler(new HttpClientHandler())
{
    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
    {
        var url = request.RequestUri!;
        string held = Path.Combine(folder, Path.GetFileName(url.AbsolutePath));
        if (url.AbsolutePath.Contains("/releases/download/" + prefix, StringComparison.Ordinal) && File.Exists(held))
        {
            var file = new FileStream(held, FileMode.Open, FileAccess.Read, FileShare.Read);
            long length = file.Length, from = request.Headers.Range?.Ranges.FirstOrDefault()?.From ?? 0;
            file.Position = from;
            var answer = new HttpResponseMessage(from > 0 ? HttpStatusCode.PartialContent : HttpStatusCode.OK) { Content = new StreamContent(file) };
            answer.Content.Headers.ContentLength = length - from;
            if (from > 0) answer.Content.Headers.ContentRange = new ContentRangeHeaderValue(from, length - 1, length);
            return answer;
        }
        if (url.Host == "api.github.com" && token is { Length: > 0 }) request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        var response = await base.SendAsync(request, ct);
        if (!response.IsSuccessStatusCode || !url.AbsolutePath.EndsWith("catalog.json", StringComparison.Ordinal)) return response;
        var catalog = JsonNode.Parse(await response.Content.ReadAsStringAsync(ct))!;
        string recommended = catalog["recommended"]?.GetValue<string>() ?? "";
        var profile = catalog["profiles"]!.AsArray().First(p => p!["id"]!.GetValue<string>() == recommended)!;
        Console.WriteLine($"  catalog revision {catalog["revision"]}, {recommended}, prefix {profile["vectorReleasePrefix"]}");
        if (profile["vectorReleasePrefix"]!.GetValue<string>() != prefix)
        {
            profile["vectorReleasePrefix"] = prefix;
            catalog["revision"] = catalog["revision"]!.GetValue<int>() + 1;
        }
        response.Content = new StringContent(catalog.ToJsonString(), Encoding.UTF8, "application/json");
        return response;
    }
}
