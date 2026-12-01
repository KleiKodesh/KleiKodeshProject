namespace KitveiHakodesh.Core.SeforimLibraryDownload
{
    /// <summary>What an on-demand library update check found (the user pressed "check now").</summary>
    public enum SeforimLibraryUpdateCheck
    {
        /// <summary>Already the newest release.</summary>
        UpToDate,

        /// <summary>A newer release exists and is being installed; progress arrives on the download stream.</summary>
        Updating,

        /// <summary>Another download or update is already running.</summary>
        Busy,

        /// <summary>The library in use is not the copy this app downloaded (Otzaria's or Zayit's): its own app updates it.</summary>
        NotOwnLibrary,

        /// <summary>A newer library is already downloaded and waits for the next start.</summary>
        WaitingForRestart,

        /// <summary>The library has no version to update from.</summary>
        Unversioned,

        /// <summary>The check itself failed (network, disk); the progress stream carries the reason.</summary>
        Failed,
    }
}
