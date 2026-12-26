using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using KitveiHakodesh.Core.Common;
using MessagePack;

namespace KitveiHakodesh.Core.SemanticSearch;

/// <summary>One grade the user gave a semantic hit: 3 exactly this, 2 relevant, 0 not relevant (Pardes's values).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class SemanticGrade
{
    public string Query { get; set; } = "";
    public long LineId { get; set; }
    public long BookId { get; set; }
    public int Grade { get; set; }
    public int Rank { get; set; }
    public string? Model { get; set; }
    public long GradedAt { get; set; }
}

/// <summary>The feedback settings and counts the UI shows.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class SemanticFeedbackState
{
    /// <summary>The user agreed to send grades (off until they do).</summary>
    public bool Consent { get; set; }
    /// <summary>Grades may be published (Pardes's <c>publish</c>).</summary>
    public bool Publish { get; set; }
    /// <summary>The user has answered the consent question once (the page asks until then).</summary>
    public bool Asked { get; set; }
    public int Grades { get; set; }
    public int Unsent { get; set; }
    public long LastSentAt { get; set; }
}

/// <summary>
/// Grades of semantic hits, kept beside the app (<c>semantic-feedback\feedback.json</c>), and sent on the user's
/// consent to Pardes's feedback service (<c>POST /v1/packages</c>, Pardes's package format 1, our app name;
/// <c>DELETE /v1/senders/{id}</c> removes everything sent). The sender id is a random UUID, nothing else identifies the user.
/// </summary>
public sealed class SemanticFeedback
{
    public const string ServiceUrl = "https://pardes-feedback.pardes.workers.dev";
    public const string AppName = "KitveiHakodesh";

    private readonly object _lock = new();
    private readonly string _path;
    private FeedbackFile _data;

    public SemanticFeedback(string? path = null)
    {
        _path = path ?? Path.Combine(AppFileLocator.ResolveWritablePath("semantic-feedback"), "feedback.json");
        _data = Load(_path);
    }

    public SemanticFeedbackState State()
    {
        lock (_lock)
            return new SemanticFeedbackState
            {
                Consent = _data.Consent, Publish = _data.Publish, Asked = _data.Asked, Grades = _data.Grades.Count,
                Unsent = _data.Grades.Count(g => g.GradedAt > _data.SentUpTo), LastSentAt = _data.LastSentAt,
            };
    }

    public void SetConsent(bool consent, bool publish)
    {
        lock (_lock) { _data.Consent = consent; _data.Publish = publish; _data.Asked = true; Save(); }
    }

    /// <summary>Saves a grade (replacing that query's grade of the line); grade &lt; 0 takes it back.</summary>
    public void Grade(SemanticGrade grade)
    {
        lock (_lock)
        {
            _data.Grades.RemoveAll(g => g.LineId == grade.LineId && string.Equals(g.Query, grade.Query, StringComparison.Ordinal));
            if (grade.Grade >= 0)
            {
                if (grade.GradedAt == 0) grade.GradedAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                _data.Grades.Add(grade);
            }
            Save();
        }
    }

    /// <summary>The grades given for one query, by line id.</summary>
    public Dictionary<long, int> GradesOf(string query)
    {
        lock (_lock)
            return _data.Grades.Where(g => string.Equals(g.Query, query, StringComparison.Ordinal))
                .ToDictionary(g => g.LineId, g => g.Grade);
    }

    /// <summary>Sends the grades not sent yet (only with consent); returns how many.</summary>
    public async Task<int> SendAsync(HttpClient http, string? appVersion, string? library, CancellationToken ct)
    {
        FeedbackPackageJson package;
        long upTo;
        lock (_lock)
        {
            if (!_data.Consent) throw new InvalidOperationException("Sending feedback needs the user's consent");
            var rows = _data.Grades.Where(g => g.GradedAt > _data.SentUpTo).ToList();
            if (rows.Count == 0) return 0;
            upTo = rows.Max(g => g.GradedAt);
            package = new FeedbackPackageJson
            {
                App = AppName, AppVersion = appVersion, Sender = _data.Sender,
                SentAt = DateTimeOffset.UtcNow.ToString("yyyy-MM-ddTHH:mm:ssZ", System.Globalization.CultureInfo.InvariantCulture),
                Library = string.IsNullOrEmpty(library) ? null : library, Publish = _data.Publish,
                Grades = rows.Select((g, i) => new GradeRowJson
                {
                    Query = g.Query, Search = "semantic:" + g.Query, LineId = g.LineId, BookId = g.BookId, Grade = g.Grade,
                    Rank = g.Rank, Model = g.Model, GradedAt = g.GradedAt, Source = "kitveihakodesh",
                }).ToList(),
            };
        }
        string json = JsonSerializer.Serialize(package, SemanticFeedbackJson.Default.FeedbackPackageJson);
        using var response = await http.PostAsync(ServiceUrl + "/v1/packages",
            new StringContent(json, Encoding.UTF8, "application/json"), ct).ConfigureAwait(false);
        if (!response.IsSuccessStatusCode)
            throw new HttpRequestException($"Feedback service answered {(int)response.StatusCode}: "
                + await response.Content.ReadAsStringAsync(ct).ConfigureAwait(false), null, response.StatusCode);
        lock (_lock)
        {
            _data.SentUpTo = Math.Max(_data.SentUpTo, upTo);
            _data.LastSentAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            Save();
        }
        return package.Grades.Count;
    }

    /// <summary>Asks the service to delete everything this sender sent, then starts a new sender id.</summary>
    public async Task DeleteSentAsync(HttpClient http, CancellationToken ct)
    {
        string sender;
        lock (_lock) sender = _data.Sender;
        using var response = await http.DeleteAsync(ServiceUrl + "/v1/senders/" + sender, ct).ConfigureAwait(false);
        response.EnsureSuccessStatusCode();
        lock (_lock)
        {
            _data.Sender = Guid.NewGuid().ToString();
            _data.SentUpTo = 0;
            _data.LastSentAt = 0;
            Save();
        }
    }

    private static FeedbackFile Load(string path)
    {
        try
        {
            if (File.Exists(path))
                return JsonSerializer.Deserialize(File.ReadAllBytes(path), SemanticFeedbackJson.Default.FeedbackFile) ?? new FeedbackFile();
        }
        catch (JsonException) { }
        return new FeedbackFile();
    }

    private void Save()
    {
        Directory.CreateDirectory(Path.GetDirectoryName(_path)!);
        string tmp = _path + ".tmp";
        File.WriteAllBytes(tmp, JsonSerializer.SerializeToUtf8Bytes(_data, SemanticFeedbackJson.Default.FeedbackFile));
        File.Move(tmp, _path, overwrite: true);
    }
}

internal sealed class FeedbackFile
{
    public string Sender { get; set; } = Guid.NewGuid().ToString();
    public bool Consent { get; set; }
    public bool Publish { get; set; }
    public bool Asked { get; set; }
    public long SentUpTo { get; set; }
    public long LastSentAt { get; set; }
    public List<SemanticGrade> Grades { get; set; } = new();
}

internal sealed class FeedbackPackageJson
{
    public int Format { get; set; } = 1;
    public string App { get; set; } = "";
    public string? AppVersion { get; set; }
    public string Sender { get; set; } = "";
    public string SentAt { get; set; } = "";
    public string? Library { get; set; }
    public bool? Publish { get; set; }
    public List<GradeRowJson> Grades { get; set; } = new();
    public int[] Searches { get; set; } = [];
    public int[] Daf { get; set; } = [];
}

internal sealed class GradeRowJson
{
    public string Query { get; set; } = "";
    public string Search { get; set; } = "";
    public long LineId { get; set; }
    public long BookId { get; set; }
    public int Grade { get; set; }
    public int Rank { get; set; }
    public string? Model { get; set; }
    public long GradedAt { get; set; }
    public string? Source { get; set; }
}

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase,
    DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull)]
[JsonSerializable(typeof(FeedbackFile))]
[JsonSerializable(typeof(FeedbackPackageJson))]
internal sealed partial class SemanticFeedbackJson : JsonSerializerContext;
