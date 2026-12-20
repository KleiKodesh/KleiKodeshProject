using System;
using System.Net.Http;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace KitveiHakodesh.Core.ErrorReports;

/// <summary>
/// Posts a "report a mistake" body to Otzaria's collector. Done here, not in the page:
/// the collector sends no CORS headers, so a fetch from the page is blocked and every
/// report looked like "no connection". The URL is fixed here so this is no open proxy.
/// </summary>
public static class ErrorReportPoster
{
    public const string Endpoint = "https://otzaria.org/api/reportingerrors";

    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(10) };

    /// <summary>Status 0 = the server was not reached (offline, DNS, timeout).</summary>
    public static async Task<(int Status, string Body, string Error)> PostAsync(string jsonBody, CancellationToken ct)
    {
        try
        {
            using var content = new StringContent(jsonBody, Encoding.UTF8, "application/json");
            using var request = new HttpRequestMessage(HttpMethod.Post, Endpoint) { Content = content };
            request.Headers.Accept.ParseAdd("application/json");
            using var response = await Http.SendAsync(request, ct).ConfigureAwait(false);
            var body = await response.Content.ReadAsStringAsync().ConfigureAwait(false);
            return ((int)response.StatusCode, body, "");
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException)
        {
            return (0, "", ex.Message);
        }
    }
}
