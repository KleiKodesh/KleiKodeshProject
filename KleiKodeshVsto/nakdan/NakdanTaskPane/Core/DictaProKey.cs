using System.Text;

namespace NakdanTaskPane.Core
{
    /// <summary>
    /// Our Dicta Nakdan API key and server address. Dicta asks that neither appear in a public
    /// repository, so both are written at build time into DictaProKey.g.cs (gitignored) by
    /// Build/seal-dicta-key.ps1 from the DICTA_API secret. Without that file the add-in builds
    /// fine and the pane offers offline nikud only.
    /// </summary>
    internal static partial class DictaProKey
    {
        static partial void Fill(ref byte[] key, ref byte[] url, ref byte[] mask);

        private static readonly string[] Values = Load();

        public static string Key => Values[0];
        public static string Url => Values[1];
        public static bool IsAvailable => Values[0].Length > 0 && Values[1].Length > 0;

        private static string[] Load()
        {
            byte[] key = null, url = null, mask = null;
            Fill(ref key, ref url, ref mask);
            return new[] { Unmask(key, mask), Unmask(url, mask) };
        }

        private static string Unmask(byte[] data, byte[] mask)
        {
            if (data == null || mask == null || mask.Length == 0)
                return string.Empty;
            var plain = new byte[data.Length];
            for (int i = 0; i < data.Length; i++)
                plain[i] = (byte)(data[i] ^ mask[i % mask.Length]);
            return Encoding.UTF8.GetString(plain);
        }
    }
}
