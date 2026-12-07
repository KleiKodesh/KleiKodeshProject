// Usage: RemindersHarness <cases.txt> <output>. For each case: the reminder as Core saves it
// (Normalized), its notification (Content) and the first-time confirmation, as Windows reads the XML.
using System.Globalization;
using System.Reflection;
using System.Text;
using KitveiHakodesh.Core.Reminders;
using Windows.Data.Xml.Dom;

static MethodInfo M(string name) =>
    typeof(WindowsReminders).GetMethod(name, BindingFlags.NonPublic | BindingFlags.Static) ?? throw new MissingMethodException(name);

var o = new StringBuilder();
foreach (string line in File.ReadAllLines(args[0], Encoding.UTF8))
{
    if (line.Length == 0 || line[0] == '#') continue;
    var f = line.Split('\t');
    var at = DateTime.ParseExact(f[2], "yyyy-MM-ddTHH:mm", CultureInfo.InvariantCulture);
    var r = new Reminder { Title = f[0], Note = f[1], Time = f[2], Sound = f[3], Style = f[4], Snooze = f[5] == "1" };
    var saved = (Reminder)M("Normalized").Invoke(null, [r, "id12", at])!;
    o.Append($"> {line}\n{saved.Id}|{saved.Title}|{saved.Note}|{saved.Time}|{saved.Sound}|{saved.Style}|{saved.Snooze}\n");
    o.Append(((XmlDocument)M("Content").Invoke(null, [saved, at])!).GetXml()).Append('\n');
    o.Append(((XmlDocument)M("Confirmation").Invoke(null, [r.Title, at])!).GetXml()).Append('\n');
}
File.WriteAllText(args[1], o.ToString(), new UTF8Encoding(false));
