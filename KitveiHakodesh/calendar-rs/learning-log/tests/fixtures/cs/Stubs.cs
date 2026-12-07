// What DailyLearningLog.cs needs from the rest of Core, without the rest of Core.
namespace MessagePack
{
    [AttributeUsage(AttributeTargets.Class)]
    public sealed class MessagePackObjectAttribute(bool keyAsPropertyName = false) : Attribute
    {
        public bool KeyAsPropertyName { get; } = keyAsPropertyName;
    }
}

namespace KitveiHakodesh.Core.Settings
{
    /// <summary>The registry, in memory.</summary>
    public static class AppSettingsRegistry
    {
        private static readonly Dictionary<string, string> Values = [];
        public static string Get(string app, string section, string key, string fallback) =>
            Values.TryGetValue($"{app}\\{section}\\{key}", out var v) ? v : fallback;
        public static void Set(string app, string section, string key, string value) => Values[$"{app}\\{section}\\{key}"] = value;
    }
}

namespace KitveiHakodesh.Core.Common
{
    public static class HandledErrorLog
    {
        public static void Report(string where, Exception ex) { }
    }
}
