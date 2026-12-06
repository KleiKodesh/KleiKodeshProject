#nullable enable
using System;
using System.Collections.Generic;
using System.IO;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace KitveiHakodesh.Core.Common.BugReport
{
    /// <summary>
    /// Sends a "report a problem" form to the relay (a Google Apps Script web app,
    /// Tools/bug-report-relay): the relay opens a public GitHub issue WITHOUT the email or the logs,
    /// keeps the logs in a private Drive folder and answers the user by email. When the relay cannot
    /// be reached, the zip is saved in <c>fallbackFolder</c> (the host passes the user's Desktop) for
    /// the user to email by hand.
    ///
    /// Linked source, compiled into Core and KitveiHakodeshLib (see <see cref="BugReportLogZip"/>).
    /// </summary>
    public static class BugReportSender
    {
        /// <summary>
        /// The relay's web-app URL ("https://script.google.com/macros/s/.../exec"), set after the
        /// relay is deployed (Tools/bug-report-relay/SETUP.md). Empty: every report goes to the
        /// fallback folder.
        /// </summary>
        public const string RelayUrl = "";

        public const int MaxDescriptionLength = 5000;
        public const int MaxEmailLength = 254;

        private static readonly Regex EmailPattern =
            new Regex(@"^[^\s@]+@[^\s@]+\.[^\s@]{2,}$", RegexOptions.CultureInvariant);

        private static readonly HttpClient Http = new HttpClient { Timeout = TimeSpan.FromSeconds(60) };

        /// <summary>True for an address the form may send (same rule as the page's check).</summary>
        public static bool IsValidEmail(string? email) =>
            !string.IsNullOrWhiteSpace(email) && email!.Length <= MaxEmailLength && EmailPattern.IsMatch(email.Trim());

        /// <summary>
        /// Builds the zip and sends the report. Never throws: a failure is in the result
        /// (Error, and SavedZipPath when the zip could be saved).
        /// </summary>
        public static async Task<BugReportResult> SendAsync(BugReportRequest request, string fallbackFolder, CancellationToken ct = default)
        {
            var result = new BugReportResult();
            string description = (request.Description ?? "").Trim();
            string email = (request.Email ?? "").Trim();
            if (description.Length == 0) { result.Error = "empty description"; return result; }
            if (description.Length > MaxDescriptionLength) description = description.Substring(0, MaxDescriptionLength);
            if (!IsValidEmail(email)) { result.Error = "invalid email"; return result; }

            string windows = BugReportLogZip.WindowsVersion();
            byte[] zip;
            try
            {
                var folders = new List<string> { BugReportLogZip.AppLogsFolder };
                folders.AddRange(request.ExtraLogFolders ?? new List<string>());
                zip = await Task.Run(() => BugReportLogZip.Build(
                    BugReportLogZip.InfoText(request, windows), description, folders, request.AttachLogs), ct).ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                HandledErrorLog.Report("BugReportSender.Build", ex);
                result.Error = "zip failed: " + ex.Message;
                return result;
            }

            if (RelayUrl.Length > 0)
            {
                try
                {
                    string body = Json(request, description, email, windows, zip);
                    using (var content = new StringContent(body, Encoding.UTF8, "application/json"))
                    // Apps Script answers a POST with a redirect to the result, which HttpClient follows as a GET.
                    using (var response = await Http.PostAsync(RelayUrl, content, ct).ConfigureAwait(false))
                    {
                        string text = await response.Content.ReadAsStringAsync().ConfigureAwait(false);
                        if (!response.IsSuccessStatusCode)
                            throw new HttpRequestException("relay answered " + (int)response.StatusCode);
                        ReadReply(text, result);
                        if (result.Sent) return result;
                    }
                }
                catch (Exception ex)
                {
                    HandledErrorLog.Report("BugReportSender.Post", ex);
                    if (result.Error.Length == 0) result.Error = ex.Message;
                }
            }
            else result.Error = "relay not configured";

            result.SavedZipPath = SaveFallback(zip, fallbackFolder, result);
            return result;
        }

        private static string SaveFallback(byte[] zip, string folder, BugReportResult result)
        {
            try
            {
                if (string.IsNullOrWhiteSpace(folder)) return "";
                Directory.CreateDirectory(folder);
                string path = Path.Combine(folder,
                    "KleiKodesh-problem-report-" + DateTime.Now.ToString("yyyy-MM-dd-HHmmss", System.Globalization.CultureInfo.InvariantCulture) + ".zip");
                File.WriteAllBytes(path, zip);
                return path;
            }
            catch (Exception ex)
            {
                HandledErrorLog.Report("BugReportSender.SaveFallback", ex);
                result.Error += "; not saved: " + ex.Message;
                return "";
            }
        }

        /// <summary>The relay's request body (Tools/bug-report-relay/Code.gs doPost reads these names).</summary>
        private static string Json(BugReportRequest request, string description, string email, string windows, byte[] zip)
        {
            using (var ms = new MemoryStream())
            {
                using (var w = new Utf8JsonWriter(ms))
                {
                    w.WriteStartObject();
                    w.WriteNumber("v", 1);
                    w.WriteString("description", description);
                    w.WriteString("email", email);
                    w.WriteString("source", request.Source ?? "");
                    w.WriteString("appVersion", request.AppVersion ?? "");
                    w.WriteString("addinVersion", request.AddinVersion ?? "");
                    w.WriteString("officeVersion", request.OfficeVersion ?? "");
                    w.WriteString("windowsVersion", windows);
                    w.WriteString("logsZipBase64", Convert.ToBase64String(zip));
                    w.WriteEndObject();
                }
                return Encoding.UTF8.GetString(ms.ToArray());
            }
        }

        /// <summary>Reads {"ok":true,"ticket":"...","issue":123} or {"ok":false,"error":"..."}.</summary>
        private static void ReadReply(string text, BugReportResult result)
        {
            using (var doc = JsonDocument.Parse(text))
            {
                var root = doc.RootElement;
                result.Sent = root.TryGetProperty("ok", out var ok) && ok.ValueKind == JsonValueKind.True;
                if (root.TryGetProperty("ticket", out var t) && t.ValueKind == JsonValueKind.String) result.Ticket = t.GetString() ?? "";
                if (root.TryGetProperty("issue", out var i) && i.ValueKind == JsonValueKind.Number && i.TryGetInt32(out int n)) result.Issue = n;
                if (!result.Sent)
                    result.Error = root.TryGetProperty("error", out var e) && e.ValueKind == JsonValueKind.String
                        ? "relay: " + e.GetString() : "relay: no ok";
            }
        }
    }
}
