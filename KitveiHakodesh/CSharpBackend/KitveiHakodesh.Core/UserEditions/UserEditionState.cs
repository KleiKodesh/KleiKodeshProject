using System;
using System.IO;

namespace KitveiHakodesh.Core.UserEditions
{
    /// <summary>One user-attached scanned edition with what the page shows about it now:
    /// <see cref="FileExists"/> for kind "file", <see cref="IsOnDisk"/> for kind "hb".</summary>
    [MessagePack.MessagePackObject(keyAsPropertyName: true)]
    public sealed class UserEditionState
    {
        public long Id { get; set; }
        public int BookId { get; set; }
        public string Kind { get; set; } = "";
        public string? FilePath { get; set; }
        public string? HbId { get; set; }
        public string Title { get; set; } = "";
        public long AddedAt { get; set; }
        public bool FileExists { get; set; }
        public bool IsOnDisk { get; set; }

        /// <param name="isHebrewBooksScanOnDisk">Whether a HebrewBooks scan id is downloaded
        /// (the caller's HebrewBooks folder).</param>
        public static UserEditionState Of(UserEdition e, Func<string, bool> isHebrewBooksScanOnDisk)
        {
            bool isFile = e.Kind == UserEditionStore.KindFile;
            return new UserEditionState
            {
                Id = e.Id, BookId = e.BookId, Kind = e.Kind, FilePath = e.FilePath, HbId = e.HbId,
                Title = e.Title, AddedAt = e.AddedAt,
                FileExists = isFile && FileIsThere(e.FilePath),
                IsOnDisk = !isFile && e.HbId != null && isHebrewBooksScanOnDisk(e.HbId),
            };
        }

        /// <summary>A file on a drive that cannot be reached (unplugged, offline share) is missing.</summary>
        private static bool FileIsThere(string? path)
        {
            if (string.IsNullOrWhiteSpace(path)) return false;
            try { return File.Exists(path); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException or NotSupportedException or ArgumentException) { return false; }
        }
    }
}
