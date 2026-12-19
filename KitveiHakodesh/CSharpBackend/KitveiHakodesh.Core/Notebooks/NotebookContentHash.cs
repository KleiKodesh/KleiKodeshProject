using System;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Security.Cryptography;
using System.Text;

namespace KitveiHakodesh.Core.Notebooks;

/// <summary>
/// A notebook's CONTENT hash: the .docx's parts (name + uncompressed bytes, in name order), not the file's bytes.
/// Measured 2026-12-16: two empty notebooks made a second apart differ as files (the zip stores times), while Word's
/// open/close and its Save without edits leave the file as it was. So the same content zipped again is no change,
/// and a backup is never sent for it. A file that is not a readable zip is hashed as bytes.
/// </summary>
public static class NotebookContentHash
{
    /// <summary>Hex SHA-256 of the notebook's content. Throws IOException / UnauthorizedAccessException when the file cannot be read.</summary>
    public static string Of(string path)
    {
        using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        try
        {
            using var zip = new ZipArchive(stream, ZipArchiveMode.Read, leaveOpen: true);
            using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            foreach (var entry in zip.Entries.OrderBy(e => e.FullName, StringComparer.Ordinal))
            {
                byte[] name = Encoding.UTF8.GetBytes(entry.FullName);
                hash.AppendData(BitConverter.GetBytes(name.Length));
                hash.AppendData(name);
                hash.AppendData(BitConverter.GetBytes(entry.Length));
                using var part = entry.Open();
                byte[] buffer = new byte[81920];
                int read;
                while ((read = part.Read(buffer, 0, buffer.Length)) > 0) hash.AppendData(buffer, 0, read);
            }
            return "zip:" + Convert.ToHexString(hash.GetHashAndReset());
        }
        catch (InvalidDataException)
        {
            stream.Position = 0;
            return "raw:" + Convert.ToHexString(SHA256.HashData(stream));
        }
    }
}
