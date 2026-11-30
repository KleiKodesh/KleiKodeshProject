using System.Net;
using KitveiHakodesh.Core.Common;

namespace KitveiHakodesh.Core.WebsiteIcons;

/// <summary>
/// Whether a website can be reached from this computer, for the red broken-link badge on its icon.
///
/// The page cannot tell: a browser fetch to another site is opaque, and a content filter (NetFree)
/// answers with its own block page, which looks like a working site. So the service asks: any
/// network failure (DNS, refused, timeout) or a filter's block answer (HTTP 418) means unreachable.
/// Only public internet addresses are contacted (same guard as <see cref="WebsiteIconCache"/>).
/// </summary>
public static class WebsiteReachabilityProbe
{
    public static readonly TimeSpan Timeout = TimeSpan.FromSeconds(8);

    private static readonly HttpClient Http = CreateClient();

    /// <summary>True when the site's own server answered; false for a non-http(s) address, a network
    /// failure, or a filter's block answer.</summary>
    public static async Task<bool> IsReachableAsync(string url, CancellationToken ct)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) ||
            (uri.Scheme != Uri.UriSchemeHttps && uri.Scheme != Uri.UriSchemeHttp))
            return false;
        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, uri.GetLeftPart(UriPartial.Authority) + "/");
            using var response = await Http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, ct);
            return response.StatusCode != (HttpStatusCode)418;
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested) { return false; } // our timeout
        catch (HttpRequestException) { return false; }
        catch (IOException) { return false; }
    }

    private static HttpClient CreateClient()
    {
        var handler = new SocketsHttpHandler
        {
            ConnectCallback = WebsiteIconCache.ConnectToPublicAddressOnlyAsync,
            MaxAutomaticRedirections = 3,
        };
        var client = new HttpClient(handler) { Timeout = Timeout };
        client.DefaultRequestHeaders.UserAgent.ParseAdd(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36");
        return client;
    }
}
