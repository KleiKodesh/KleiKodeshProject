namespace KitveiHakodesh.Core.GoogleDrive;

/// <summary>
/// The app's Google OAuth client, type "Desktop app" (Google Cloud project of KleiKodesh). For an installed app
/// Google treats the client secret as not secret (it ships in every copy; PKCE protects the sign-in), so it lives
/// here in the source. Scope drive.file: the app sees only the files it made itself, nothing else in the user's Drive.
/// Empty = not set up yet: the backup reports <see cref="GoogleDriveSignIn.IsConfigured"/> false.
/// </summary>
internal static class GoogleDriveClientConfig
{
    public const string ClientId = "425365303284-t8c61uceluicu7sami9r2hmr0vamds6m.apps.googleusercontent.com";
    public const string ClientSecret = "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";
    public const string Scope = "https://www.googleapis.com/auth/drive.file";
}
