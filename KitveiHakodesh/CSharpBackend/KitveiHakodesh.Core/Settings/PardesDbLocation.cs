using System;
using System.IO;
using System.Text;

namespace KitveiHakodesh.Core.Settings
{
    /// <summary>
    /// Where the Pardes app keeps its seforim.db, in Pardes's own order: the environment variable
    /// <c>SEFORIMAPP_DATABASE_PATH</c>, then its saved Java preference
    /// (<c>HKCU\Software\JavaSoft\Prefs\io\github\efrul\pardes</c>, value <c>database_path</c>),
    /// then its default folder <c>%APPDATA%\io.github.efrul.pardes\databases\seforim.db</c>.
    /// </summary>
    public static class PardesDbLocation
    {
        public const string EnvironmentVariable = "SEFORIMAPP_DATABASE_PATH";
        public const string PreferencesKey = @"Software\JavaSoft\Prefs\io\github\efrul\pardes";
        public const string PreferencesValue = "database_path";

        /// <summary>The candidate paths, in order (existence not checked; null entries skipped).</summary>
        public static string[] Candidates()
        {
            var list = new System.Collections.Generic.List<string>(3);
            string? env = Environment.GetEnvironmentVariable(EnvironmentVariable);
            if (!string.IsNullOrWhiteSpace(env)) list.Add(env!);
            string? pref = ReadPreference();
            if (!string.IsNullOrWhiteSpace(pref)) list.Add(pref!);
            list.Add(DefaultPath);
            return list.ToArray();
        }

        public static string DefaultPath =>
            Path.Combine(UserProfile.RoamingAppData, "io.github.efrul.pardes", "databases", "seforim.db");

        private static string? ReadPreference()
        {
#if NET
            if (!OperatingSystem.IsWindows()) return null;
#endif
            try
            {
                using var key = UserProfile.Hive.OpenSubKey(PreferencesKey);
                return key?.GetValue(PreferencesValue) is string raw ? DecodeJavaPreference(raw) : null;
            }
            catch
            {
                return null;
            }
        }

        /// <summary>
        /// Undoes java.util.prefs.WindowsPreferences' value escaping: <c>//</c> is a backslash,
        /// a backslash is <c>/</c>, <c>/u</c> + 4 hex digits is that character, <c>/</c> + letter
        /// is the upper-case letter.
        /// </summary>
        public static string DecodeJavaPreference(string s)
        {
            var sb = new StringBuilder(s.Length);
            for (int i = 0; i < s.Length; i++)
            {
                char c = s[i];
                if (c == '\\') { sb.Append('/'); continue; }
                if (c != '/' || i + 1 >= s.Length) { sb.Append(c); continue; }
                char n = s[i + 1];
                if (n == '/') { sb.Append('\\'); i++; }
                else if (n == 'u' && i + 5 < s.Length
                    && int.TryParse(s.AsSpan(i + 2, 4), System.Globalization.NumberStyles.AllowHexSpecifier,
                        System.Globalization.CultureInfo.InvariantCulture, out int code))
                { sb.Append((char)code); i += 5; }
                else { sb.Append(n); i++; }
            }
            return sb.ToString();
        }
    }
}
