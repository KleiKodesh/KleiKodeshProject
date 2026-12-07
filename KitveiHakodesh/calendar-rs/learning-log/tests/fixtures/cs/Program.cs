// Usage: LogHarness <scenario.txt> <work folder> <output> [full]
// One line per step (tab-separated); every answer is written to <output>, which tests/parity.rs compares
// with what the Rust port answers to the same steps. Paths are written relative to <work folder>.
using System.Text;
using KitveiHakodesh.Core.DailyLearning;
using KitveiHakodesh.Core.Settings;

string scenario = args[0], root = Path.GetFullPath(args[1]), output = args[2];
bool full = args.Length > 3 && args[3] == "full";
if (Directory.Exists(root)) Directory.Delete(root, true);
Directory.CreateDirectory(root);
var o = new StringBuilder();

string Rel(string path) => path.Length == 0 ? "" : Path.GetRelativePath(root, path).Replace('\\', '/');
string At(string rel) => rel.Trim().Length == 0 ? rel : Path.Combine(root, rel);
string Show(DailyLearningLogResult r) =>
    "marks=" + string.Join("|", r.Marks.Select(m => $"{m.Cycle}:{m.Times}:{string.Join(",", m.Reviews)}")) +
    " path=" + Rel(r.Path) + " error=" + (r.Error is null or "locked" or "noFolder" or "exists" or "bad review" or "bad date" ? r.Error ?? "" : "other");

foreach (string line in File.ReadAllLines(scenario, Encoding.UTF8))
{
    if (line.Length == 0 || line[0] == '#') continue;
    var f = line.Split('\t');
    o.Append("> ").Append(line.Length > 120 ? line[..120] : line).Append('\n');
    switch (f[0])
    {
        case "folder": AppSettingsRegistry.Set("KitveiHakodesh", "DailyLearning", "LogFolder", f.Length > 1 && f[1].Length > 0 ? At(f[1]) : ""); break;
        case "day": o.Append(Show(DailyLearningLog.Day(f[1]))).Append('\n'); break;
        case "days":
            foreach (var r in DailyLearningLog.Days(f[1].Split(',')).Days) o.Append(Show(r)).Append('\n');
            break;
        case "mark": o.Append(Show(DailyLearningLog.Mark(f[1], f[2], f[3], int.Parse(f[4])))).Append('\n'); break;
        case "unmark": o.Append(Show(DailyLearningLog.Unmark(f[1], f[2], int.Parse(f[3])))).Append('\n'); break;
        case "move": o.Append(Show(DailyLearningLog.MoveTo(f.Length > 1 ? At(f[1]) : ""))).Append('\n'); break;
        case "write":
            Directory.CreateDirectory(Path.GetDirectoryName(At(f[1]))!);
            File.WriteAllBytes(At(f[1]), Convert.FromBase64String(f[2]));
            break;
        case "touch": File.WriteAllBytes(At(f[1]), []); break;
        case "rm": File.Delete(At(f[1])); break;
        case "dump":
            o.Append(File.Exists(At(f[1])) ? Convert.ToBase64String(File.ReadAllBytes(At(f[1]))) : "missing").Append('\n');
            break;
        case "exists": o.Append(File.Exists(At(f[1])) ? "yes" : "no").Append('\n'); break;
        case "parse": o.Append(HebrewDates.Parse(f[1])?.ToString() ?? "null").Append('\n'); break;
        case "variants":
        {
            int key = HebrewDates.DayKey(f[1])!.Value;
            foreach (string v in Variants(HebrewDates.Format(key)))
                o.Append(v).Append('\t').Append(HebrewDates.Parse(v)?.ToString() ?? "null").Append('\n');
            break;
        }
        case "fmt":
        {
            // Every `step`th day (every day with "full"): its Hebrew date, and that date read back.
            var day = DateTime.ParseExact(f[1], "yyyy-MM-dd", null);
            var end = DateTime.ParseExact(f[2], "yyyy-MM-dd", null);
            int step = full ? 1 : int.Parse(f[3]);
            for (; day <= end; day = day.AddDays(step))
            {
                int key = day.Year * 10000 + day.Month * 100 + day.Day;
                string text = HebrewDates.Format(key);
                o.Append(key).Append('\t').Append(text).Append('\t').Append(HebrewDates.Parse(text)?.ToString() ?? "null").Append('\n');
            }
            break;
        }
        default: throw new InvalidDataException(line);
    }
}
File.WriteAllText(output, o.ToString(), new UTF8Encoding(false));

// The ways people write a date (same list in tests/parity.rs).
static IEnumerable<string> Variants(string d)
{
    var w = d.Split(' ');
    yield return d;
    yield return d.Replace("׳", "").Replace("״", "");
    yield return d.Replace("׳", "'").Replace("״", "\"");
    yield return d.Replace("״", "”").Replace("׳", "’");
    yield return string.Join(' ', w[..^1]) + " ה" + w[^1];
    yield return w[0] + " ב" + string.Join(' ', w[1..]);
    yield return d.Replace("חשון", "מרחשוון").Replace("סיון", "סיוון").Replace("אדר א׳", "אדר ראשון").Replace("אדר ב׳", "אדר שני");
    yield return d.Replace("חשון", "חשוון").Replace("אדר א׳", "אדר א").Replace("אדר ב׳", "אדרב");
    yield return d.Replace(' ', '-');
    yield return "  " + d.Replace(" ", "   ") + " ";
    yield return string.Join(' ', w[..^1]) + " " + (5000 + Value(w[^1]));
}

static int Value(string word) => word.Where(c => c is not ('׳' or '״')).Sum(c => "אבגדהוזחטיכלמנסעפצקרשת".IndexOf(c) switch
{
    < 0 => 0,
    int i and < 9 => i + 1,
    int i and < 18 => (i - 8) * 10,
    int i => (i - 17) * 100,
});
