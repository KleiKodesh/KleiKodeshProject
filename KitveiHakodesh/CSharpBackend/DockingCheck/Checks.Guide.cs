using System;
using System.Collections;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Windows.Forms;
using KitveiHakodeshLib.AppWindow;

namespace DockingCheck
{
    // C: the guide, in tab drags and in whole-window drags.
    internal sealed partial class Checks
    {
        /// <summary>What ScreenDocking shows over the windows at one moment.</summary>
        private sealed class Overlays
        {
            public bool Guide, Shade, Preview, Card;
            public Rectangle GuideBounds, ShadeBounds, PreviewBounds;
            public string Spots = "", Hot = "", Order = "";
            public readonly Dictionary<string, Point> Centers = new Dictionary<string, Point>();
            public bool Any => Guide || Shade || Preview || Card;

            public override string ToString()
            {
                var parts = new List<string>();
                if (Guide) parts.Add("guide lit[" + Hot + "]");
                if (Shade) parts.Add("shade");
                if (Preview) parts.Add("preview " + Text(PreviewBounds));
                if (Card) parts.Add("card");
                return parts.Count == 0 ? "nothing" : string.Join(", ", parts);
            }
        }

        private const BindingFlags Hidden = BindingFlags.Instance | BindingFlags.Static | BindingFlags.NonPublic | BindingFlags.Public;

        // The overlays are private to ScreenDocking: read by name. A renamed one stops the check, it never passes by mistake.
        private static Form Overlay(string field)
        {
            FieldInfo info = typeof(ScreenDocking).GetField(field, Hidden);
            if (info == null) throw new StepException("ScreenDocking has no field " + field + ": update DockingCheck");
            return info.GetValue(null) is Form form && !form.IsDisposed && form.Visible ? form : null;
        }

        private Overlays Look() => UI(() =>
        {
            var seen = new Overlays();
            List<IntPtr> order = Win.ZOrder();
            var named = new List<KeyValuePair<int, string>>();
            Form Find(string field, string name)
            {
                Form form = Overlay(field);
                if (form != null) named.Add(new KeyValuePair<int, string>(order.IndexOf(form.Handle), name));
                return form;
            }
            Form guide = Find("_dockGuide", "guide"), shade = Find("_guideShade", "shade"), preview = Find("_dropPreview", "preview"), card = Find("_ghost", "card");
            seen.Order = string.Join(">", named.OrderBy(n => n.Key).Select(n => n.Value));
            seen.Guide = guide != null;
            seen.Shade = shade != null;
            seen.Preview = preview != null;
            seen.Card = card != null;
            if (shade != null) seen.ShadeBounds = shade.Bounds;
            if (preview != null) seen.PreviewBounds = preview.Bounds;
            if (guide == null) return seen;

            seen.GuideBounds = guide.Bounds;
            Type type = guide.GetType();
            MethodInfo tileOf = type.GetMethod("TileOf", Hidden);
            var spots = new List<string>();
            foreach (object spot in (IEnumerable)type.GetField("_spots", Hidden).GetValue(guide))
            {
                spots.Add(spot.ToString());
                var tile = (Rectangle)tileOf.Invoke(guide, new[] { spot });
                seen.Centers[spot.ToString()] = new Point(guide.Left + tile.Left + tile.Width / 2, guide.Top + tile.Top + tile.Height / 2);
            }
            seen.Spots = string.Join(",", spots);
            seen.Hot = type.GetField("_hot", Hidden).GetValue(guide)?.ToString() ?? "";
            return seen;
        });

        private static Point Middle(Rectangle r) => new Point(r.Left + r.Width / 2, r.Top + r.Height / 2);

        private static Point Inside(Rectangle r, double x, double y) => new Point(r.Left + (int)(r.Width * x), r.Top + (int)(r.Height * y));

        /// <summary>Moves one pixel and back: a step of the drag with nothing else changed.</summary>
        private static void Nudge()
        {
            Point p = Win.Cursor;
            Win.MoveTo(new Point(p.X + 1, p.Y));
            Wait(80);
            Win.MoveTo(p);
            Wait(250);
        }

        private static void GlideAndLook(Point to, int steps = 25)
        {
            Win.Glide(to, steps);
            Wait(350);
        }

        /// <summary>With something in hand: onto the target, then to one of its guide's buttons.</summary>
        private Overlays HoverButton(Form target, string spot)
        {
            Rectangle frame = Frame(target);
            Overlays seen = Look();
            // A tab still over its own window shows that one's guide.
            if (!seen.Guide || !frame.Contains(Middle(seen.GuideBounds)) || !frame.Contains(Win.Cursor))
            {
                // Away from the edges, the strip and the buttons, as a hand comes.
                GlideAndLook(Inside(frame, 0.35, 0.6));
                seen = Look();
            }
            if (!seen.Guide) throw new StepException("no guide over the target; shown: " + seen);
            if (!seen.Centers.TryGetValue(spot, out Point at)) throw new StepException("the guide has no button " + spot + ", only " + seen.Spots);
            GlideAndLook(at, 15);
            return Look();
        }

        private Overlays DropOnButton(Form moved, Form target, string spot)
        {
            Grab(moved);
            Overlays seen = HoverButton(target, spot);
            Win.Release();
            Wait(1500);
            CloseSnapAssist();
            return seen;
        }

        /// <summary>Takes hold of the window by its title bar, or of its first tab and off the strip.</summary>
        private void Pick(TabWindow source, bool tab)
        {
            if (!tab) { Grab(source); return; }
            Raise(source);
            Win.Glide(Middle(UI(() => source.TabOnScreen(0))), 8);
            Wait(150);
            Win.Press();
            Win.Glide(Inside(Frame(source), 0.8, 0.5), 10);
        }

        private void CheckNothingLeft(string name)
        {
            Wait(300);
            Overlays seen = Look();
            Report.Check(name, !seen.Any, "on screen: " + seen);
        }

        private Rectangle Half(string side)
        {
            int x = _work.Left + _work.Width / 2, y = _work.Top + _work.Height / 2;
            switch (side)
            {
                case "Left": return Rectangle.FromLTRB(_work.Left, _work.Top, x, _work.Bottom);
                case "Right": return Rectangle.FromLTRB(x, _work.Top, _work.Right, _work.Bottom);
                case "Top": return Rectangle.FromLTRB(_work.Left, _work.Top, _work.Right, y);
                default: return Rectangle.FromLTRB(_work.Left, y, _work.Right, _work.Bottom);
            }
        }

        private void Guide()
        {
            foreach (bool tab in new[] { true, false })
            {
                string c = "C " + (tab ? "tab" : "window");

                void With(string name, Action<TabWindow, TabWindow> body) => Scenario(c + " " + name, () =>
                {
                    TabWindow target = OpenTarget(), source = OpenSource();
                    Wait(700);
                    body(source, target);
                });

                With("buttons", (source, target) => Buttons(c, tab, source, target));
                With("zones", (source, target) => EdgeZones(c, tab, source, target));

                With("moving about", (source, target) =>
                {
                    Rectangle frame = Frame(target);
                    Pick(source, tab);
                    HoverButton(target, "Left");
                    int gone = 0, looks = 0;
                    // Back and forth over the guide, inside the target: up at every look.
                    for (int i = 0; i < 6; i++)
                    {
                        Win.Glide(Inside(frame, i % 2 == 0 ? 0.75 : 0.25, 0.5), 8);
                        Overlays seen = Look();
                        looks++;
                        if (!seen.Guide || !seen.Shade) gone++;
                    }
                    Report.Check(c + ": stays up while moving over the window", gone == 0, gone + " of " + looks + " looks without it");
                    Win.Tap(Win.VK_ESCAPE);
                    Wait(300);
                });

                With("Escape", (source, target) =>
                {
                    Rectangle from = Frame(source), over = Frame(target);
                    Pick(source, tab);
                    HoverButton(target, "Left");
                    Win.Tap(Win.VK_ESCAPE);
                    Wait(500);
                    CheckNothingLeft(c + ": nothing left after Escape");
                    Win.Release();
                    Wait(1200);
                    CheckUnmoved(c + ": Escape docks nothing (source)", source, from);
                    CheckUnmoved(c + ": Escape docks nothing (target)", target, over);
                    Report.Check(c + ": Escape moves no tab", Tabs(source) == 2 && Tabs(target) == 2 && WindowCount() == 2, Counts(source, target));
                });

                With("Shift", (source, target) =>
                {
                    Rectangle over = Frame(target);
                    Pick(source, tab);
                    HoverButton(target, "Left");
                    Win.Key(Win.VK_SHIFT, true);
                    Wait(150);
                    Nudge();
                    Overlays seen = Look();
                    Report.Check(c + ": Shift hides the guide", !seen.Guide && !seen.Shade && !seen.Preview, "on screen: " + seen);
                    Win.Release();
                    Wait(1200);
                    Win.Key(Win.VK_SHIFT, false);
                    CheckNothingLeft(c + ": nothing left after a Shift drop");
                    CheckUnmoved(c + ": a Shift drop leaves the target", target, over);
                    Form free = tab ? NewWindow(source, target) : source;
                    Report.Check(c + ": a Shift drop docks nothing", free != null && !Snapped(free) && Tabs(target) == 2,
                        (free == null ? "no window for the tab" : Place(free)) + "; " + Counts(source, target));
                });

                foreach (string spot in tab ? new[] { "Left", "Bottom", "Into" } : new[] { "Right", "Top", "Into" })
                    With("drop on " + spot, (source, target) => DropOn(c, tab, spot, source, target));

                if (tab) With("own window", (source, target) => OwnWindow(source));
                else With("ordinary drop", OrdinaryDrop);

                foreach (string who in new[] { "target", "source" })
                    With(who + " closed mid-drag", (source, target) =>
                    {
                        Pick(source, tab);
                        HoverButton(target, "Left");
                        UI(() => (who == "target" ? target : source).Close());
                        Wait(600);
                        Nudge();
                        Overlays seen = Look();
                        Report.Check(c + ": " + who + " closed mid-drag, the guide goes", !seen.Guide && !seen.Shade, "on screen: " + seen);
                        Win.Release();
                        Wait(1200);
                        CheckNothingLeft(c + ": nothing left after the " + who + " closed mid-drag");
                        Form stays = who == "target" ? source : target;
                        Report.Check(c + ": " + who + " closed mid-drag, the other lives", !stays.IsDisposed, Place(stays));
                    });
            }
        }

        private void Buttons(string c, bool tab, TabWindow source, TabWindow target)
        {
            Rectangle frame = Frame(target);
            var sample = new Point(frame.Right - 60, frame.Bottom - 60); // the dragged window covers the left part
            Desktop.Clear();
            Raise(target);
            Color plain = PixelAt(sample);
            Pick(source, tab);
            GlideAndLook(Inside(frame, 0.35, 0.6));
            Overlays seen = Look();
            Report.Check(c + ": guide with 5 buttons", seen.Guide && seen.Spots == "Left,Right,Top,Bottom,Into", seen + "; buttons " + seen.Spots);
            if (!seen.Guide) throw new StepException("no guide to go on with");
            Point middle = Middle(seen.GuideBounds), wanted = Middle(frame);
            Report.Check(c + ": centered", Math.Abs(middle.X - wanted.X) <= 1 && Math.Abs(middle.Y - wanted.Y) <= 1, "guide " + Text(seen.GuideBounds) + " in " + Text(frame));
            // A tab over the middle always goes into the tabs; a whole window there means nothing yet.
            Report.Check(c + ": the window's middle lights " + (tab ? "Into" : "nothing"), seen.Hot == (tab ? "Into" : ""), "lit: " + seen.Hot);
            Color grayed = PixelAt(sample);
            Report.Check(c + ": the window is grayed", seen.Shade && seen.ShadeBounds == frame && Light(plain) - Light(grayed) >= 30,
                "pixel " + Hex(plain) + " -> " + Hex(grayed) + ", shade " + Text(seen.ShadeBounds));
            if (!tab) Picture(c, "plain", seen);

            foreach (string spot in new[] { "Left", "Right", "Top", "Bottom", "Into" })
            {
                seen = HoverButton(target, spot);
                Rectangle place = spot == "Into" ? frame : Half(spot);
                Report.Check(c + ": button " + spot, seen.Hot == spot && seen.Preview && seen.PreviewBounds == place && seen.Order.StartsWith("guide"),
                    "lit " + seen.Hot + ", preview " + Text(seen.PreviewBounds) + " (wanted " + Text(place) + "), front to back " + seen.Order);
                if (spot == "Right" && tab)
                {
                    // In a corner of the guide, between two buttons, and just outside it: the same picture, so no card.
                    Color between = PixelAt(new Point(seen.GuideBounds.Left + 8, seen.GuideBounds.Top + 8));
                    Color outside = PixelAt(new Point(seen.GuideBounds.Left - 12, seen.GuideBounds.Top - 12));
                    Report.Check(c + ": no frame behind the buttons", Math.Abs(Light(between) - Light(outside)) <= 6, "between " + Hex(between) + ", outside " + Hex(outside));
                }
                if (spot == "Right" || spot == "Into") Picture(c, spot, seen);
            }
            SaveShot(c + " screen", _screen, print: false);
            Win.Tap(Win.VK_ESCAPE);
            Wait(300);
        }

        private void EdgeZones(string c, bool tab, TabWindow source, TabWindow target)
        {
            Rectangle frame = Frame(target), from = Frame(source);
            Pick(source, tab);
            GlideAndLook(Inside(frame, 0.35, 0.6));
            // Their reach: 30% of the window for a tab, 8% for a whole window.
            double near = tab ? 0.15 : 0.04;
            var zones = new Dictionary<string, Point>
            {
                ["Left"] = Inside(frame, near, 0.6),
                ["Right"] = Inside(frame, 1 - near, 0.6),
                ["Bottom"] = Inside(frame, 0.5, 1 - near),
            };
            // Below the strip's own reach (three bars). A whole window has no top zone: the tab row is there.
            int strip = UI(() => target.PageStripHeightPx) * 3 + 10;
            if (tab && strip < frame.Height * 0.28) zones["Top"] = new Point(Middle(frame).X, frame.Top + strip);
            else Report.Skip(c + ": edge zone Top", "the strip is there");
            foreach (KeyValuePair<string, Point> zone in zones)
            {
                GlideAndLook(zone.Value);
                Overlays lit = Look();
                Report.Check(c + ": edge zone " + zone.Key + " lights its button", lit.Guide && lit.Hot == zone.Key && lit.PreviewBounds == Half(zone.Key), lit.ToString());
            }

            // Off the window: the desktop below the source.
            GlideAndLook(Inside(_work, 0.25, 0.8));
            Overlays seen = Look();
            Report.Check(c + ": gone when off the window", !seen.Guide && !seen.Shade, "on screen: " + seen);
            GlideAndLook(SnapPoint("right"));
            seen = Look();
            Report.Check(c + ": no guide at the screen's edge", !seen.Guide && !seen.Shade && seen.PreviewBounds == Half("Right"), "on screen: " + seen);
            Win.Tap(Win.VK_ESCAPE);
            Wait(400);
            CheckNothingLeft(c + ": nothing left after Escape at the edge");
            Win.Release();
            Wait(1000);
            CheckUnmoved(c + ": Escape at the edge docks nothing", source, from);
        }

        private void DropOn(string c, bool tab, string spot, TabWindow source, TabWindow target)
        {
            Rectangle from = Frame(source), over = Frame(target);
            Pick(source, tab);
            HoverButton(target, spot);
            Win.Release();
            Wait(1800);
            CloseSnapAssist();
            CheckNothingLeft(c + ": nothing left after the drop on " + spot);
            // Docking (users, 2026-12-22): a floating target takes the other half; Into leaves it.
            if (spot == "Into") CheckUnmoved(c + ": drop on Into, the target stays", target, over);
            else CheckPlace(c + ": drop on " + spot + ", the target takes the other half", target,
                Half(spot == "Left" ? "Right" : spot == "Right" ? "Left" : spot == "Top" ? "Bottom" : "Top"));
            if (spot == "Into")
            {
                bool joined = tab ? Tabs(target) == 3 && Tabs(source) == 1 : Tabs(target) == 4 && source.IsDisposed;
                Report.Check(c + ": drop on Into joins the tabs", joined, Counts(source, target));
                return;
            }
            Form docked = tab ? NewWindow(source, target) : source;
            if (docked == null) { Report.Check(c + ": drop on " + spot, false, "no window for the tab; " + Counts(source, target)); return; }
            CheckPlace(c + ": drop on " + spot, docked, Half(spot));
            if (tab) CheckUnmoved(c + ": drop on " + spot + ", the source stays", source, from);
        }

        private void OwnWindow(TabWindow source)
        {
            Pick(source, true);
            GlideAndLook(Inside(Frame(source), 0.35, 0.6));
            Overlays seen = Look();
            Report.Check("C tab: over its own window, the sides only", seen.Guide && seen.Spots == "Left,Right,Top,Bottom", seen + "; buttons " + seen.Spots);
            Win.Tap(Win.VK_ESCAPE);
            Wait(300);
        }

        private void OrdinaryDrop(TabWindow source, TabWindow target)
        {
            Size size = Frame(source).Size;
            Pick(source, false);
            GlideAndLook(Inside(Frame(target), 0.3, 0.7));
            Win.Release();
            Wait(1200);
            CheckNothingLeft("C window: nothing left after an ordinary drop");
            Report.Check("C window: let go off the buttons, it stays there", !Snapped(source) && Frame(source).Size == size && Tabs(target) == 2,
                Place(source) + "; " + Counts(source, target));
        }

        private int Tabs(TabWindow window) => UI(() => window.IsDisposed ? 0 : window.Tabs.Count);
        private int WindowCount() => UI(() => Application.OpenForms.OfType<TabWindow>().Count());
        private Form NewWindow(params Form[] known) => UI<Form>(() => Application.OpenForms.OfType<TabWindow>().FirstOrDefault(w => !known.Contains(w)));
        private string Counts(TabWindow source, TabWindow target) => "tabs: source " + Tabs(source) + ", target " + Tabs(target) + "; windows " + WindowCount();

        // ── Pictures ─────────────────────────────────────────────────────────────

        private static int Light(Color c) => (c.R * 3 + c.G * 6 + c.B) / 10;
        private static string Hex(Color c) => "#" + c.R.ToString("X2") + c.G.ToString("X2") + c.B.ToString("X2");

        private static Color PixelAt(Point p)
        {
            using (Bitmap one = Win.Shot(new Rectangle(p, new Size(1, 1)))) return one.GetPixel(0, 0);
        }

        // The guide's picture, and each button's card color beside its drawing (the accent when lit).
        private void Picture(string c, string name, Overlays seen)
        {
            SaveShot(c + " guide " + name, Rectangle.Inflate(seen.GuideBounds, 30, 30), print: true);
            IEnumerable<string> buttons = seen.Centers.Select(b => b.Key + " " + Hex(PixelAt(new Point(b.Value.X - 14, b.Value.Y - 14))));
            Report.Note(c + " " + name + ": " + string.Join(", ", buttons) + "; gap " + Hex(PixelAt(new Point(seen.GuideBounds.Left + 8, seen.GuideBounds.Top + 8))));
        }

        /// <summary>Saves a picture; printed too as base64 PNG under 20 KB, made smaller until it is.</summary>
        private void SaveShot(string name, Rectangle area, bool print)
        {
            try
            {
                area.Intersect(_screen);
                Directory.CreateDirectory("shots");
                foreach (char bad in Path.GetInvalidFileNameChars()) name = name.Replace(bad, '-');
                name = (_mode + " " + name).Replace(' ', '-');
                using (Bitmap shot = Win.Shot(area))
                {
                    shot.Save(Path.Combine("shots", name + ".png"), ImageFormat.Png);
                    if (!print) return;
                    for (double scale = 1; scale > 0.1; scale *= 0.75)
                        using (var small = new Bitmap(Math.Max(1, (int)(shot.Width * scale)), Math.Max(1, (int)(shot.Height * scale))))
                        using (var stream = new MemoryStream())
                        {
                            using (Graphics g = Graphics.FromImage(small))
                            {
                                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                                g.DrawImage(shot, new Rectangle(Point.Empty, small.Size));
                            }
                            small.Save(stream, area == _screen ? ImageFormat.Jpeg : ImageFormat.Png); // the whole screen: far too large as PNG
                            if (stream.Length * 4 / 3 >= 20000) continue;
                            Console.WriteLine("PNG-BASE64 " + name + " " + small.Width + "x" + small.Height + " " + Convert.ToBase64String(stream.ToArray()));
                            return;
                        }
                    Report.Note("picture " + name + " too large for the log, it is in the artifact only");
                }
            }
            catch (Exception ex) { Report.Note("no picture " + name + ": " + ex.Message); }
        }
    }
}
