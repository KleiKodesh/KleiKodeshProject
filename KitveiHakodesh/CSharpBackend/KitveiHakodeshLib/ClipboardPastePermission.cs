using System;
using Microsoft.Web.WebView2.Core;

namespace KitveiHakodeshLib
{
    /// <summary>
    /// Paste in the app's own menus and ribbon reads the clipboard (navigator.clipboard.read), which WebView2 asks the user about
    /// when the host gives no answer. Word and LibreOffice paste without asking: the app's own page may read it, and nothing else
    /// is answered here - any other permission, and any page shown in a frame (a website, a local HTML page), is asked as before.
    /// Nothing is saved in the profile.
    /// </summary>
    internal static class ClipboardPastePermission
    {
        /// <summary>For every view of the app, before its first page loads.</summary>
        public static void Attach(CoreWebView2 core)
        {
            // A frame allowed to read the clipboard (the Websites page's allow="clipboard-read") may ask in the name of the app's
            // address. A frame's own event comes first; handled there, the view's below never answers for it.
            core.FrameCreated += (s, e) => e.Frame.PermissionRequested += (frame, request) =>
            {
                if (request.PermissionKind == CoreWebView2PermissionKind.ClipboardRead) request.Handled = true;
            };
            core.PermissionRequested += (s, request) =>
            {
                if (request.PermissionKind != CoreWebView2PermissionKind.ClipboardRead || !IsApp(request.Uri)) return;
                try { request.SavesInProfile = false; }
                catch (Exception ex) when (ex is InvalidCastException || ex is NotImplementedException) { return; }      // an old Runtime: asked as before
                request.State = CoreWebView2PermissionState.Allow;
            };
        }

        private static bool IsApp(string address) =>
            Uri.TryCreate(address, UriKind.Absolute, out Uri uri)
            && uri.Scheme == Uri.UriSchemeHttp && uri.IsDefaultPort
            && uri.Host.Equals("kitveihakodesh-app", StringComparison.OrdinalIgnoreCase);
    }
}
