using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace KitveiHakodeshLib
{
    // The pictures in the tab strip's hover card ('captureTabPreview'): the page asks for a small picture of a
    // window's content and keeps it itself (layout/tabPreviews.ts). Nothing is kept or written here.
    public partial class AppViewer
    {
        // The view of each app window this page draws, by its key (UI thread).
        private readonly Dictionary<string, WebView2> _appWindowViews = new Dictionary<string, WebView2>();

        private void TrackAppWindowView(string windowKey, WebView2 view, Form window)
        {
            _appWindowViews[windowKey] = view;
            window.FormClosed += (s, e) =>
            {
                if (_appWindowViews.TryGetValue(windowKey, out WebView2 current) && current == view) _appWindowViews.Remove(windowKey);
            };
        }

        private void HandleCaptureTabPreview(JsonElement root, string id)
        {
            string key = root.TryGetProperty("windowKey", out var k) ? (k.GetString() ?? "") : "";
            float Number(string name) => root.TryGetProperty(name, out var n) && n.TryGetSingle(out float v) ? v : 0;
            var area = new RectangleF(Number("x"), Number("y"), Number("w"), Number("h"));
            var size = new Size((int)Number("width"), (int)Number("height"));
            RaiseOnUi(async () =>
            {
                string image = "";
                try
                {
                    WebView2 view = _appWindowViews.TryGetValue(key, out WebView2 own) ? own : key.Length == 0 ? _webView : null;
                    byte[] whole = await CaptureViewAsync(view, CoreWebView2CapturePreviewImageFormat.Jpeg, 1500);
                    if (whole != null) image = await Task.Run(() => CropPreview(whole, area, size));
                }
                catch (Exception ex) { Log("tab preview: " + ex.Message); }
                _bridge.Reply(id, new { image });
            });
        }

        /// <summary>The <paramref name="area"/> (fractions) of an encoded picture, drawn at <paramref name="size"/>, as a data URL.</summary>
        private static string CropPreview(byte[] encoded, RectangleF area, Size size)
        {
            using (var whole = Image.FromStream(new MemoryStream(encoded)))
            {
                var source = RectangleF.Intersect(
                    new RectangleF(area.X * whole.Width, area.Y * whole.Height, area.Width * whole.Width, area.Height * whole.Height),
                    new RectangleF(0, 0, whole.Width, whole.Height));
                if (source.Width < 1 || source.Height < 1 || size.Width < 1 || size.Height < 1) return "";
                // Never enlarged (the page's sizes are rounded up).
                size = new Size(Math.Min(size.Width, whole.Width), Math.Min(size.Height, whole.Height));
                using (var small = new Bitmap(size.Width, size.Height, PixelFormat.Format24bppRgb))
                using (var stream = new MemoryStream())
                {
                    using (var g = Graphics.FromImage(small))
                    {
                        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                        g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                        g.DrawImage(whole, new RectangleF(0, 0, size.Width, size.Height), source, GraphicsUnit.Pixel);
                    }
                    small.Save(stream, ImageFormat.Jpeg);
                    return "data:image/jpeg;base64," + Convert.ToBase64String(stream.ToArray());
                }
            }
        }
    }
}
