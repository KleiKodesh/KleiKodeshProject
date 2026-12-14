using System;
using System.Collections.Generic;
using System.Drawing;
using System.Windows.Forms;

namespace KitveiHakodeshLib.AppWindow
{
    public static partial class ScreenDocking
    {
        // ── Fillers between docked windows ────────────────────────────────────────
        //
        // Docked windows leave a thin gap along each line between them, where the desktop showed
        // through. A plain strip in the windows' own strip color sits behind each line, kept
        // directly below the group's windows, so the gap shows it instead. A strip is a few dozen KB
        // of screen memory; it never takes focus or clicks and has no taskbar button.

        // Wider than any gap, so it fills it whatever its cause; the windows cover the rest.
        private const int FillerThickness = 12;

        private static readonly Dictionary<SnapGroup, List<GapFiller>> Fillers = new Dictionary<SnapGroup, List<GapFiller>>();

        /// <summary>Puts every group's fillers on its lines, and removes those of groups that are gone.</summary>
        private static void UpdateGapFillers()
        {
            foreach (SnapGroup gone in new List<SnapGroup>(Fillers.Keys))
                if (!SnapGroups.Contains(gone)) { foreach (GapFiller f in Fillers[gone]) f.Dispose(); Fillers.Remove(gone); }
            foreach (SnapGroup group in SnapGroups) UpdateGapFillers(group);
        }

        private static void UpdateGapFillers(SnapGroup group)
        {
            List<KeyValuePair<int, Rectangle>> lines = GroupLines(group);
            if (!Fillers.TryGetValue(group, out List<GapFiller> fillers)) Fillers[group] = fillers = new List<GapFiller>();
            while (fillers.Count > lines.Count) { fillers[fillers.Count - 1].Dispose(); fillers.RemoveAt(fillers.Count - 1); }
            while (fillers.Count < lines.Count) fillers.Add(new GapFiller());

            Form lowest = LowestShownMember(group);
            Color color = FillerColor(group);
            // The line being dragged looks like the app's other drag handles (the side panel's sash:
            // the accent at 40%), and is drawn above the windows so the whole line shows.
            Color dragged = Palette.Blend(color, AccentColor, 0.4);
            for (int i = 0; i < lines.Count; i++)
            {
                GapFiller filler = fillers[i];
                if (lowest == null) { filler.Hide(); continue; }
                bool isDragged = _draggedGroup == group && _draggedLine == lines[i].Key;
                Color wanted = isDragged ? dragged : color;
                if (filler.BackColor != wanted) filler.BackColor = wanted;
                if (filler.Bounds != lines[i].Value) filler.Bounds = lines[i].Value;
                if (!filler.Visible) filler.Show();
                const uint SWP_NOSIZE = 0x1, SWP_NOMOVE = 0x2, SWP_NOACTIVATE = 0x10, SWP_NOOWNERZORDER = 0x200;
                // Dragged: on top of everything. Else directly below the group's lowest window:
                // behind all of them, above whatever is behind the group.
                IntPtr after = isDragged ? IntPtr.Zero : lowest.Handle;
                SetWindowPos(filler.Handle, after, 0, 0, 0, 0, SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE | SWP_NOOWNERZORDER);
            }
        }

        // The line being dragged: MainLine, or the index of the slot whose own line it is.
        private const int MainLine = -1;
        private static SnapGroup _draggedGroup;
        private static int _draggedLine;

        private static void SetDraggedLine(SnapGroup group, int line)
        {
            if (_draggedGroup == group && _draggedLine == line) return;
            SnapGroup before = _draggedGroup;
            _draggedGroup = group;
            _draggedLine = line;
            if (before != null && before != group && SnapGroups.Contains(before)) UpdateGapFillers(before);
        }

        /// <summary>A drag of a line ended (WM_EXITSIZEMOVE): its filler goes back to normal.</summary>
        private static void EndLineDrag()
        {
            SnapGroup group = _draggedGroup;
            if (group == null) return;
            _draggedGroup = null;
            if (SnapGroups.Contains(group)) LayoutGroup(group); // once, by Windows snap (ScreenDocking.WindowsSnap.cs)
        }

        // The group's lines between two shown windows: each one's id (MainLine or a slot index) and its filler's rectangle.
        private static List<KeyValuePair<int, Rectangle>> GroupLines(SnapGroup group)
        {
            var lines = new List<KeyValuePair<int, Rectangle>>();
            bool[] shown = { SlotShown(group.Slots[0]), SlotShown(group.Slots[1]) };
            int half = FillerThickness / 2;
            if (shown[0] && shown[1])
            {
                Rectangle first = RectOf(group, 0, -1);
                Rectangle area = group.Area;
                lines.Add(new KeyValuePair<int, Rectangle>(MainLine, group.Rows
                    ? Rectangle.FromLTRB(area.Left, first.Bottom - half, area.Right, first.Bottom + half)
                    : Rectangle.FromLTRB(first.Right - half, area.Top, first.Right + half, area.Bottom)));
            }
            for (int i = 0; i < 2; i++)
            {
                SnapSlot slot = group.Slots[i];
                if (!IsShown(slot.A) || !IsShown(slot.B)) continue;
                Rectangle a = RectOf(group, i, 0), whole = RectOf(group, i, -1);
                lines.Add(new KeyValuePair<int, Rectangle>(i, group.Rows
                    ? Rectangle.FromLTRB(a.Right - half, whole.Top, a.Right + half, whole.Bottom)
                    : Rectangle.FromLTRB(whole.Left, a.Bottom - half, whole.Right, a.Bottom + half)));
            }
            return lines;
        }

        private static bool SlotShown(SnapSlot slot) => IsShown(slot.A) || IsShown(slot.B);

        // In its place on screen: not minimized, not maximized (then it covers the lines itself).
        private static bool IsShown(Form window)
            => window != null && !window.IsDisposed && window.IsHandleCreated && window.Visible
               && window.WindowState == FormWindowState.Normal;

        // The group's window lowest in the window order; null when any of them is maximized or none is shown.
        private static Form LowestShownMember(SnapGroup group)
        {
            var members = new HashSet<IntPtr>();
            foreach (SnapSlot slot in group.Slots)
                foreach (Form window in new[] { slot.A, slot.B })
                {
                    if (window == null || window.IsDisposed || !window.IsHandleCreated) continue;
                    if (window.WindowState == FormWindowState.Maximized) return null;
                    if (IsShown(window)) members.Add(window.Handle);
                }
            if (members.Count == 0) return null;
            IntPtr lowest = IntPtr.Zero;
            for (IntPtr h = GetTopWindow(IntPtr.Zero); h != IntPtr.Zero; h = GetWindow(h, GW_HWNDNEXT))
                if (members.Contains(h)) lowest = h;
            return lowest == IntPtr.Zero ? null : Control.FromHandle(lowest) as Form;
        }

        private static Color FillerColor(SnapGroup group)
        {
            foreach (SnapSlot slot in group.Slots)
                foreach (Form window in new[] { slot.A, slot.B })
                    if (window is FluentChromeTabsForm tabs && !tabs.IsDisposed) return tabs.StripBackColor;
            return DarkMode ? Color.FromArgb(32, 32, 32) : Color.FromArgb(243, 243, 243);
        }

        // A member's place in the window order changed: its group's fillers go back beneath the group.
        private static void OnMemberWindowOrderChanged(Form window)
        {
            SnapGroup group = GroupOf(window, out _, out _);
            if (group == null || !Fillers.ContainsKey(group)) return;
            window.BeginInvoke(new Action(() => { if (SnapGroups.Contains(group)) UpdateGapFillers(group); }));
        }

        /// <summary>A plain strip of color. Never takes focus or clicks; no taskbar button.</summary>
        private sealed class GapFiller : Form
        {
            public GapFiller()
            {
                FormBorderStyle = FormBorderStyle.None;
                ShowInTaskbar = false;
                StartPosition = FormStartPosition.Manual;
            }

            protected override bool ShowWithoutActivation => true;

            protected override CreateParams CreateParams
            {
                get
                {
                    CreateParams cp = base.CreateParams;
                    cp.ExStyle |= WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW;
                    return cp;
                }
            }
        }
    }
}
