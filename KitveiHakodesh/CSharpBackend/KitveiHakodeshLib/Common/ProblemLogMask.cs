using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.RegularExpressions;
using KitveiHakodesh.Core.Common;

namespace KitveiHakodeshLib.Common
{
    /// <summary>
    /// Takes the personal details out of a log the user may publish (ProblemLogFile): paths, web addresses, file
    /// names, Hebrew text (book names, searches), email addresses, the user's and the computer's name. The same value
    /// gets the same label all through ("file-1.pdf"), so what happened to one file can still be followed.
    /// Kept, since a fault cannot be found without them: the app's own files, Windows' and Program Files' paths.
    /// When in doubt where a value ends, the rest of the line goes with it.
    /// </summary>
    internal sealed class ProblemLogMask
    {
        private const RegexOptions Options = RegexOptions.CultureInvariant | RegexOptions.IgnoreCase;
        private const string PathStart = @"(?<![\p{L}\p{N}])(?:[a-z]:[\\/]|\\\\(?![.?]\\)(?=[^\\\s])|%(?:APP|ProgramFiles(?:\(x86\))?|WINDIR)%[\\/])";
        /// <summary>A longer line is cut before the rules run: some take quadratic time on one long line.</summary>
        private const int MaxLineLength = 2000;

        // " in D:\a\src\Program.cs:line 97": the build machine's folders say nothing.
        private static readonly Regex StackSource = new Regex(@" in (?:[a-z]:[\\/]|/)[^\r\n]*?([^\\/\r\n]+\.cs:line \d+)", Options);
        private static readonly Regex Url = new Regex(@"(?<![\p{L}\p{N}])([a-z][a-z0-9+.-]*://)([^/\s""'<>]*)([^\s""<>]*)", Options);
        // What may stand right after an address: ":line:column" and closing marks.
        private static readonly Regex UrlEnd = new Regex(@"(?::\d+){0,2}[)\]}',;.]*$", Options);
        private static readonly Regex PercentEncoded = new Regex(@"[^\s""'<>&=]*%[0-9a-f]{2}[^\s""'<>&]*", Options);
        // hbsearch.exe's line about a search: the words themselves, in any language.
        private static readonly Regex SearchRequest = new Regex(@"(?<=\brequest=').+(?=')", Options);
        private static readonly Regex Account = new Regex(@"(?<=\buser )[^\\/\r\n]{1,64}\\.+?(?= session |$)", Options);
        // No file name holds a double quote, so the next one ends the path. An apostrophe can be part of the name:
        // the last one on the line ends it.
        private static readonly Regex QuotedPath = new Regex(@"(?:""(?<path>" + PathStart + @"[^""]*)""|'(?<path>" + PathStart + @".*)'(?![\p{L}\p{N}]))", Options);
        private static readonly Regex OpenPath = new Regex(PathStart + @".*?(?= -> | \(\d+ bytes\)|$)", Options);
        // In the app's, Windows' and the programs' folders: a program, a log or a page file, or one folder. Anything
        // else there can be the user's own file.
        private static readonly Regex KnownFile = new Regex(
            @"^%[^%]+%(?:[\\/][\w.-]*[\\/]?$|[\\/][^""'<>|:*?]*?\.(?:exe|dll|sys|mui|pak|log|json|js|css|config|db)(?![\p{L}\p{N}.]))", Options);
        private static readonly Regex Email = new Regex(@"[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+", Options);
        private static readonly Regex BareFile = new Regex(@"[^\s""'\\/:=(),<>\[\]]+\.(?:pdf|docx?|docm|dotx?|rtf|odt|txt|html?|mht|epub|xlsx?|pptx?|csv|zip|jpe?g|png)(?![\p{L}\p{N}])", Options);
        private static readonly Regex OwnLabel = new Regex(@"^file-\d+(?:\.[a-z0-9]{1,5})?$", Options);
        // Everything but English and typographic marks: Hebrew written in a wrong encoding is a row of other signs,
        // from which it can be read back.
        private const string Foreign = @"[^\x00-\x7F\u00A0\u00B7\u2010-\u2027\u2190-\u2193]";
        private static readonly Regex Hebrew = new Regex(Foreign + @"(?:[\s\p{P}\p{N}]*" + Foreign + ")*", Options);
        private static readonly Regex Extension = new Regex(@"\.[a-z0-9]{1,5}$", Options);

        private readonly Dictionary<string, string> _labels = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        private readonly Dictionary<string, int> _counts = new Dictionary<string, int>();
        private readonly List<KeyValuePair<string, string>> _knownFolders = new List<KeyValuePair<string, string>>();
        private readonly List<KeyValuePair<Regex, string>> _names = new List<KeyValuePair<Regex, string>>();

        public ProblemLogMask()
        {
            AddFolder(AppRootFolder.Path, "%APP%");
            AddFolder(Environment.GetEnvironmentVariable("ProgramW6432"), "%ProgramFiles%");
            AddFolder(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "%ProgramFiles%");
            AddFolder(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "%ProgramFiles(x86)%");
            AddFolder(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "%WINDIR%");
            // The profile folder's name can differ from the account's (a renamed or a Microsoft account).
            AddName(System.IO.Path.GetFileName(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile).TrimEnd('\\')), "%USER%");
            AddName(Environment.UserName, "%USER%");
            AddName(Environment.MachineName, "%COMPUTER%");
            AddName(Environment.UserDomainName, "%DOMAIN%"); // a workplace's or a school's name
        }

        public string Apply(string text) =>
            string.Join("\n", text.Replace("\r\n", "\n").Split('\n').Select(ApplyToLine)).Replace("\n", Environment.NewLine);

        private string ApplyToLine(string line)
        {
            if (line.Length == 0) return line;
            line = Cut(line);
            if (line.Contains(".cs:line ")) line = StackSource.Replace(line, " in $1");
            line = SearchRequest.Replace(line, m => Label("text", m.Value));
            line = Account.Replace(line, "%USER%");
            line = Url.Replace(line, MaskUrl);
            foreach (var folder in _knownFolders) line = ReplaceFolder(line, folder.Key, folder.Value);
            line = MaskPaths(line);
            line = PercentEncoded.Replace(line, m => Label("text", m.Value));
            line = Email.Replace(line, m => Label("email", m.Value));
            line = BareFile.Replace(line, m => OwnLabel.IsMatch(m.Value) ? m.Value : FileLabel(m.Value));
            line = Hebrew.Replace(line, m => Label("text", m.Value));
            foreach (var name in _names) line = name.Key.Replace(line, name.Value);
            return line;
        }

        private static string Cut(string line)
        {
            if (line.Length <= MaxLineLength) return line;
            // Back to a whole word: half a file name or address would not be known as one.
            int end = line.LastIndexOfAny(new[] { ' ', '\t' }, MaxLineLength);
            return line.Substring(0, Math.Max(end, 0)) + " [... long line cut]";
        }

        private string MaskPaths(string text)
        {
            text = QuotedPath.Replace(text, m => m.Value[0] + MaskPath(m.Groups["path"].Value) + m.Value[0]);
            return OpenPath.Replace(text, m => MaskPath(m.Value));
        }

        private string MaskPath(string path)
        {
            Match known = KnownFile.Match(path);
            if (!known.Success || BareFile.IsMatch(known.Value)) return FileLabel(path);
            return known.Length == path.Length ? path : known.Value + MaskPaths(path.Substring(known.Length));
        }

        /// <summary>The app's own page files stay as they are; of this computer's servers the address without the path.</summary>
        private string MaskUrl(Match m)
        {
            string scheme = m.Groups[1].Value, host = m.Groups[2].Value, rest = m.Groups[3].Value;
            string end = UrlEnd.Match(rest).Value;
            rest = rest.Substring(0, rest.Length - end.Length);
            if (host.Equals("kitveihakodesh-app", StringComparison.OrdinalIgnoreCase) && (rest.Length <= 1 || Regex.IsMatch(rest, @"^/assets/[\w./-]+$", Options)))
                return m.Value;
            if (rest.Length <= 1 && Regex.IsMatch(host, @"^(localhost|127\.0\.0\.1|\+)(:\d+)?$", Options)) return m.Value;
            return Label("url", scheme + host + rest) + end;
        }

        private string FileLabel(string path)
        {
            string trimmed = path.TrimEnd(' ', '.', ',', ';', ':', ')');
            return Label("file", trimmed) + Extension.Match(trimmed).Value + path.Substring(trimmed.Length);
        }

        private string Label(string kind, string value)
        {
            string key = kind + "|" + value;
            if (!_labels.TryGetValue(key, out string label))
            {
                _counts.TryGetValue(kind, out int count);
                _counts[kind] = ++count;
                _labels[key] = label = kind + "-" + count;
            }
            return label;
        }

        private void AddFolder(string folder, string name)
        {
            folder = folder?.TrimEnd('\\', '/');
            // A drive's root is no folder of ours: everything on the drive would count as known.
            if (string.IsNullOrEmpty(folder) || folder.Length <= 3 || _knownFolders.Any(f => f.Key.Equals(folder, StringComparison.OrdinalIgnoreCase))) return;
            _knownFolders.Add(new KeyValuePair<string, string>(folder, name));
        }

        /// <summary>Whole folder names only: "C:\Program Files" is not the start of "C:\Program Files (x86)".</summary>
        private static string ReplaceFolder(string line, string folder, string name) =>
            line.IndexOf(folder, StringComparison.OrdinalIgnoreCase) < 0 ? line
                : Regex.Replace(line, Regex.Escape(folder) + @"(?=[\\/""']|$)", name.Replace("$", "$$"), Options);

        private void AddName(string name, string label)
        {
            if (!string.IsNullOrEmpty(name))
                _names.Add(new KeyValuePair<Regex, string>(new Regex(@"(?<![\p{L}\p{N}%])" + Regex.Escape(name) + @"(?![\p{L}\p{N}%])", Options), label));
        }
    }
}
