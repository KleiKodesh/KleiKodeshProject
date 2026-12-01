using System;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading;
using System.Threading.Tasks;

namespace NakdanTaskPane.Core
{
    /// <summary>
    /// Online nikud by Dicta's Nakdan API, with our key, used the way Dicta's API rules ask:
    /// one request at a time, at least <see cref="MinSpacing"/> apart, up to <see cref="MaxChars"/>
    /// characters each.
    /// </summary>
    public static class DictaProClient
    {
        /// <summary>Dicta's limit per request.</summary>
        public const int MaxChars = 30000;

        /// <summary>Dicta asks for 10-20 seconds between requests and none in parallel.</summary>
        public static readonly TimeSpan MinSpacing = TimeSpan.FromSeconds(10);

        private static readonly HttpClient Http = new HttpClient { Timeout = TimeSpan.FromSeconds(90) };
        private static readonly SemaphoreSlim OneAtATime = new SemaphoreSlim(1, 1);
        private static DateTime _lastRequestUtc = DateTime.MinValue;

        public static bool IsAvailable => DictaProKey.IsAvailable;

        /// <summary>How long until the next request may start (zero when it may start now).</summary>
        public static TimeSpan WaitBeforeNextRequest
        {
            get
            {
                TimeSpan left = _lastRequestUtc + MinSpacing - DateTime.UtcNow;
                return left > TimeSpan.Zero ? left : TimeSpan.Zero;
            }
        }

        /// <summary>The text with Dicta's vowels (first option per word).</summary>
        public static async Task<string> VowelizeAsync(string text, DictaGenre genre, CancellationToken cancellationToken)
        {
            if (string.IsNullOrWhiteSpace(text))
                return text;
            if (!IsAvailable)
                throw new InvalidOperationException(NakdanTaskPane.Properties.Strings.Err_OnlineUnavailable);

            await OneAtATime.WaitAsync(cancellationToken).ConfigureAwait(false);
            try
            {
                TimeSpan wait = WaitBeforeNextRequest;
                if (wait > TimeSpan.Zero)
                    await Task.Delay(wait, cancellationToken).ConfigureAwait(false);
                _lastRequestUtc = DateTime.UtcNow;
                return ExtractFirstOptions(await PostAsync(text, genre, cancellationToken).ConfigureAwait(false));
            }
            finally
            {
                OneAtATime.Release();
            }
        }

        public static string GenreName(DictaGenre genre)
        {
            switch (genre)
            {
                case DictaGenre.Rabbinic: return "rabbinic";
                case DictaGenre.Premodern: return "premodern";
                default: return "modern";
            }
        }

        private static async Task<JsonArray> PostAsync(string text, DictaGenre genre, CancellationToken cancellationToken)
        {
            string body = JsonSerializer.Serialize(new
            {
                task = "nakdan",
                data = text,
                genre = GenreName(genre),
                addmorph = false,
                keepmetagim = true,
                useTokenization = true,
                keepqq = false,
                matchpartial = true,
                apiKey = DictaProKey.Key,
            });

            HttpResponseMessage response;
            try
            {
                response = await Http.PostAsync(DictaProKey.Url,
                    new StringContent(body, Encoding.UTF8, "text/plain"), cancellationToken).ConfigureAwait(false);
            }
            catch (HttpRequestException ex)
            {
                throw new OnlineUnreachableException(ex);
            }
            catch (TaskCanceledException ex) when (!cancellationToken.IsCancellationRequested)
            {
                throw new OnlineUnreachableException(ex);   // timeout
            }

            string json;
            using (response)
            {
                json = await response.Content.ReadAsStringAsync().ConfigureAwait(false);
                int status = (int)response.StatusCode;
                // Server down or busy: same as no internet, so the rest is done offline.
                if (status >= 500 || status == 429)
                    throw new OnlineUnreachableException(new HttpRequestException("Dicta API " + status + ": " + json));
                if (!response.IsSuccessStatusCode)
                    throw new InvalidOperationException("Dicta API " + status + ": " + json);
            }

            if (!(JsonNode.Parse(json) is JsonObject root) || !(root["data"] is JsonArray data))
                throw new InvalidOperationException("Dicta API: unexpected reply: " + json);
            return data;
        }

        private static string ExtractFirstOptions(JsonArray data)
        {
            var sb = new StringBuilder();
            foreach (JsonNode item in data)
            {
                if (!(item is JsonObject token))
                    continue;
                string str = token["str"]?.GetValue<string>() ?? string.Empty;
                var options = (token["nakdan"] as JsonObject)?["options"] as JsonArray;
                string first = (options != null && options.Count > 0 ? (options[0] as JsonObject)?["w"]?.GetValue<string>() : null);
                sb.Append(string.IsNullOrEmpty(first) ? str : first.Replace("|", ""));
            }
            return sb.ToString();
        }
    }

    /// <summary>No internet, or Dicta's server did not answer: the caller may switch to offline nikud.</summary>
    public sealed class OnlineUnreachableException : Exception
    {
        public OnlineUnreachableException(Exception inner)
            : base(NakdanTaskPane.Properties.Strings.Err_NoInternet, inner) { }
    }
}
