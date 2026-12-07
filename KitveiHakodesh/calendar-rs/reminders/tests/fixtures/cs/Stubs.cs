// What WindowsReminders.cs needs from the rest of Core.
namespace MessagePack
{
    [AttributeUsage(AttributeTargets.Class)]
    public sealed class MessagePackObjectAttribute(bool keyAsPropertyName = false) : Attribute
    {
        public bool KeyAsPropertyName { get; } = keyAsPropertyName;
    }
}
