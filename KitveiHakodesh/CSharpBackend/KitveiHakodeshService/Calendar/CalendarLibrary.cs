using System.Runtime.InteropServices;
using KitveiHakodesh.Core.Common;
using MessagePack;

namespace KitveiHakodeshService.Calendar;

/// <summary>
/// The calendar library, kleikodesh_calendar.dll (calendar-rs/core): Hebrew dates, holidays,
/// zmanim, places and daily learning - the same DLL the calendar program uses, installed once in
/// the app root (the folder above KitveiHakodeshService\). One C call carries MessagePack in and
/// out (maps with named fields); the methods and their arguments are in calendar-rs/core/src/api.rs.
/// A date is [year, month, day]. Thread-safe; loaded on first use; never throws for a missing DLL
/// (<see cref="Available"/> is false and every call returns null).
/// </summary>
public static unsafe class CalendarLibrary
{
    public const string DllName = "kleikodesh_calendar.dll";

    private sealed class Entry
    {
        public delegate* unmanaged<byte*, byte*, nuint, nuint*, byte*> Call;
        public delegate* unmanaged<byte*, nuint, void> Free;
    }

    private static readonly Lazy<Entry?> Lib = new(Load);

    private static Entry? Load()
    {
        string[] roots = [AppFileLocator.AppRoot, AppFileLocator.DataRoot, AppContext.BaseDirectory];
        foreach (string root in roots)
        {
            string path;
            try { path = Path.Combine(root, DllName); } catch { continue; }
            if (!File.Exists(path) || !NativeLibrary.TryLoad(path, out nint h)) continue;
            if (!NativeLibrary.TryGetExport(h, "kk_calendar_call", out nint call)
                || !NativeLibrary.TryGetExport(h, "kk_calendar_free", out nint free)) continue;
            return new Entry
            {
                Call = (delegate* unmanaged<byte*, byte*, nuint, nuint*, byte*>)call,
                Free = (delegate* unmanaged<byte*, nuint, void>)free,
            };
        }
        return null;
    }

    /// <summary>True when the DLL was found and loaded.</summary>
    public static bool Available => Lib.Value is not null;

    /// <summary>One method, raw: MessagePack arguments in, the MessagePack answer out
    /// (<c>{"error": "..."}</c> on a failure), or null when the DLL is missing.</summary>
    public static byte[]? CallRaw(string method, ReadOnlySpan<byte> args)
    {
        var lib = Lib.Value;
        if (lib is null) return null;
        byte[] name = System.Text.Encoding.UTF8.GetBytes(method + "\0");
        nuint len = 0;
        fixed (byte* n = name)
        fixed (byte* a = args)
        {
            byte* p = lib.Call(n, a, (nuint)args.Length, &len);
            if (p is null) return null;
            try { return new ReadOnlySpan<byte>(p, checked((int)len)).ToArray(); }
            finally { lib.Free(p, len); }
        }
    }

    /// <summary>One method, typed. Null when the DLL is missing or the method answered an error
    /// (<see cref="LastError"/> holds it).</summary>
    public static TResult? Call<TArgs, TResult>(string method, TArgs args) where TResult : class
        => Decode<TResult>(CallRaw(method, MessagePackSerializer.Serialize(args, Ipc.MsgPack.Options)));

    private static TResult? Decode<TResult>(byte[]? answer) where TResult : class
    {
        if (answer is null) return null;
        if (ErrorOf(answer) is { } e) { LastError = e; return null; }
        return MessagePackSerializer.Deserialize<TResult>(answer, Ipc.MsgPack.Options);
    }

    /// <summary>The error text when an answer is the library's <c>{"error": "..."}</c>, else null.</summary>
    public static string? ErrorOf(byte[] answer)
    {
        var reader = new MessagePackReader(answer);
        if (reader.NextMessagePackType != MessagePackType.Map) return null;
        try
        {
            int n = reader.ReadMapHeader();
            if (n != 1 || reader.NextMessagePackType != MessagePackType.String || reader.ReadString() != "error") return null;
            return reader.NextMessagePackType == MessagePackType.String ? reader.ReadString() : null;
        }
        catch (MessagePackSerializationException) { return null; }
    }

    /// <summary>The <c>calendar.&lt;method&gt;</c> RPC op: the page's MessagePack arguments go to the
    /// library as they are and its answer comes back as the result, so every library method is
    /// reachable with nothing to add here (vue-frontend/src/features/hebrew-calendar/calendarService.ts).</summary>
    public static byte[] Rpc(string method, byte[]? args)
    {
        if (!Available) return Ipc.RpcResponse.Err($"{DllName} was not found beside the app.");
        byte[]? answer = CallRaw(method, args is { Length: > 0 } ? args : NoArgs);
        if (answer is null) return Ipc.RpcResponse.Err($"calendar.{method}: no answer.");
        return ErrorOf(answer) is { } e ? Ipc.RpcResponse.Err($"calendar.{method}: {e}") : Ipc.RpcResponse.Ok(answer);
    }

    [ThreadStatic] private static string? _lastError;
    /// <summary>The last error a method answered on this thread.</summary>
    public static string? LastError { get => _lastError; private set => _lastError = value; }

    // ── Typed methods ────────────────────────────────────────────────────────────────

    /// <summary>The month grid (6 weeks of cells) for a Gregorian month.</summary>
    public static List<CalendarCell>? Month(int year, int month, int? place = null)
        => Call<MonthArgs, List<CalendarCell>>("month", new MonthArgs { Year = year, Month = month, Place = place });

    /// <summary>A day's zmanim for the given settings (place, community, shown lines).</summary>
    public static CalendarDay? Day(DateOnly date, CalendarSettings settings, DateTimeOffset? now = null)
        => Call<DayArgs, CalendarDay>("day", new DayArgs
        {
            Date = Ymd(date), Settings = settings, Now = now?.ToUnixTimeMilliseconds(),
        });

    /// <summary>Seven week rows (main special times: candle lighting, end of Shabbat, fasts; omer, molad) from a start date.</summary>
    public static List<CalendarWeekRow>? Week(DateOnly start, CalendarSettings settings)
        => Call<WeekArgs, List<CalendarWeekRow>>("week", new WeekArgs { Start = Ymd(start), Settings = settings });

    /// <summary>The daily-learning lines for a date (with the four reviews when asked).</summary>
    public static List<CalendarLearningLine>? Learning(DateOnly date, bool reviews = false)
        => Call<LearningArgs, List<CalendarLearningLine>>("learning", new LearningArgs { Date = Ymd(date), Reviews = reviews });

    /// <summary>Places whose name matches the text (Hebrew or English): id and full path.</summary>
    public static List<CalendarNamed<int>>? SearchPlaces(string text, int limit = 20)
        => Call<SearchArgs, List<CalendarNamed<int>>>("search_places", new SearchArgs { Text = text, Limit = limit });

    /// <summary>The communities (minhagim) and the default one.</summary>
    public static CalendarCommunities? Communities()
        => Decode<CalendarCommunities>(CallRaw("communities", NoArgs));

    /// <summary>The zmanim disclaimer text.</summary>
    public static string? Disclaimer()
    {
        byte[]? answer = CallRaw("disclaimer", NoArgs);
        if (answer is null) return null;
        var reader = new MessagePackReader(answer);
        return reader.NextMessagePackType == MessagePackType.String ? reader.ReadString() : null;
    }

    /// <summary>An empty MessagePack map: the arguments of a method that takes none.</summary>
    private static ReadOnlySpan<byte> NoArgs => [0x80];

    private static int[] Ymd(DateOnly d) => [d.Year, d.Month, d.Day];
}

// ── Wire types (names as the Rust side's serde names) ────────────────────────────────

[MessagePackObject] public sealed class MonthArgs
{
    [Key("year")] public int Year { get; set; }
    [Key("month")] public int Month { get; set; }
    [Key("place")] public int? Place { get; set; }
}

[MessagePackObject] public sealed class WeekArgs
{
    [Key("start")] public int[] Start { get; set; } = [];
    [Key("settings")] public CalendarSettings Settings { get; set; } = new();
}

[MessagePackObject] public sealed class DayArgs
{
    [Key("date")] public int[] Date { get; set; } = [];
    [Key("settings")] public CalendarSettings Settings { get; set; } = new();
    [Key("now")] public long? Now { get; set; }
}

[MessagePackObject] public sealed class LearningArgs
{
    [Key("date")] public int[] Date { get; set; } = [];
    [Key("reviews")] public bool Reviews { get; set; }
}

[MessagePackObject] public sealed class SearchArgs
{
    [Key("text")] public string Text { get; set; } = "";
    [Key("limit")] public int? Limit { get; set; }
}

/// <summary>The zmanim choices (the calendar's settings file uses the same names).
/// Null fields take the library's defaults (Jerusalem, the default community, its lines).</summary>
[MessagePackObject] public sealed class CalendarSettings
{
    [Key("placeId")] public int? PlaceId { get; set; }
    [Key("community")] public string Community { get; set; } = "";
    [Key("shown")] public List<string>? Shown { get; set; }
}

[MessagePackObject] public sealed class CalendarCell
{
    [Key("date")] public int[] Date { get; set; } = [];
    [Key("hebrew")] public string Hebrew { get; set; } = "";
    [Key("holidays")] public List<string> Holidays { get; set; } = [];
    [Key("parasha")] public string? Parasha { get; set; }
    [Key("in_month")] public bool InMonth { get; set; }
}

/// <summary>A special time shown in the day's own row of the week.</summary>
[MessagePackObject] public sealed class CalendarRowTime
{
    [Key("label")] public string Label { get; set; } = "";
    [Key("time")] public string Time { get; set; } = "";
    [Key("sign")] public string Sign { get; set; } = "";
}

[MessagePackObject] public sealed class CalendarWeekRow
{
    [Key("date")] public int[] Date { get; set; } = [];
    [Key("day_name")] public string DayName { get; set; } = "";
    [Key("hebrew")] public string Hebrew { get; set; } = "";
    [Key("parasha")] public string? Parasha { get; set; }
    [Key("holidays")] public List<string> Holidays { get; set; } = [];
    [Key("chanukah")] public string? Chanukah { get; set; }
    [Key("times")] public List<CalendarRowTime> Times { get; set; } = [];
    [Key("extras")] public List<string> Extras { get; set; } = [];
}

[MessagePackObject] public sealed class CalendarZman
{
    [Key("name")] public string Name { get; set; } = "";
    [Key("label")] public string Label { get; set; } = "";
    [Key("time")] public string Time { get; set; } = "";
    [Key("sign")] public string Sign { get; set; } = "";
    [Key("missing")] public bool Missing { get; set; }
    [Key("next")] public bool Next { get; set; }
    [Key("passed")] public bool Passed { get; set; }
    /// <summary>A special time of this day (candle lighting, end of Shabbat, a fast...).</summary>
    [Key("special")] public bool Special { get; set; }
}

[MessagePackObject] public sealed class CalendarDay
{
    [Key("title")] public string Title { get; set; } = "";
    [Key("place_path")] public string PlacePath { get; set; } = "";
    [Key("zmanim")] public List<CalendarZman> Zmanim { get; set; } = [];
    [Key("tomorrow")] public bool Tomorrow { get; set; }
    [Key("primary")] public List<string> Primary { get; set; } = [];
}

[MessagePackObject] public sealed class CalendarLearningLine
{
    [Key("key")] public string Key { get; set; } = "";
    [Key("label")] public string Label { get; set; } = "";
    [Key("review")] public int Review { get; set; }
    [Key("location")] public string Location { get; set; } = "";
    [Key("date")] public int[] Date { get; set; } = [];
    [Key("link")] public string Link { get; set; } = "";
}

[MessagePackObject] public sealed class CalendarNamed<TKey>
{
    [Key("key")] public TKey Key { get; set; } = default!;
    [Key("name")] public string Name { get; set; } = "";
}

[MessagePackObject] public sealed class CalendarCommunities
{
    [Key("default")] public string Default { get; set; } = "";
    [Key("list")] public List<CalendarNamed<string>> List { get; set; } = [];
}
