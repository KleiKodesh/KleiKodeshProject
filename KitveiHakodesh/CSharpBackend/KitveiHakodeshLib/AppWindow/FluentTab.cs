using System;
using System.Drawing;

namespace KitveiHakodeshLib.AppWindow
{
    /// <summary>
    /// One tab of a <see cref="FluentChromeTabsForm" />. The page draws the tabs; this is the window's
    /// hidden copy (kept in sync by ChromeTabsMirror) that screen docking reads and moves.
    /// </summary>
    public class FluentTab
    {
        private string _title;

        public FluentTab(string title)
        {
            _title = title ?? string.Empty;
        }

        /// <summary>The window currently hosting this tab, or null when the tab is detached.</summary>
        public FluentChromeTabsForm Owner { get; internal set; }

        /// <summary>The tab's caption (shown on the drag ghost).</summary>
        public string Title
        {
            get { return _title; }
            set { _title = value ?? string.Empty; }
        }

        /// <summary>Optional 16x16 icon (drag ghost).</summary>
        public Image Icon { get; set; }

        /// <summary>Arbitrary user data associated with the tab (the page's tab id).</summary>
        public object Tag { get; set; }
    }

    /// <summary>Event arguments carrying the tab an event relates to.</summary>
    public class FluentTabEventArgs : EventArgs
    {
        public FluentTabEventArgs(FluentTab tab)
        {
            Tab = tab;
        }

        public FluentTab Tab { get; }
    }

    /// <summary>What happened to a tab dragged outside its strip.</summary>
    public enum FluentTabDragPhase
    {
        /// <summary>It just left the strip.</summary>
        Started,
        /// <summary>It moved, still outside.</summary>
        Moved,
        /// <summary>It came back over its strip, where it reorders again.</summary>
        Returned,
        /// <summary>The button was released outside the strip.</summary>
        Dropped,
        /// <summary>The drag was given up: Escape, or the mouse was taken away.</summary>
        Cancelled,
    }

    /// <summary>A tab dragged outside the page's strip (<see cref="FluentChromeTabsForm.RaisePageTabDrag" />).</summary>
    public class FluentTabDragOutsideEventArgs : FluentTabEventArgs
    {
        public FluentTabDragOutsideEventArgs(FluentTab tab, Point screenPoint, FluentTabDragPhase phase)
            : base(tab)
        {
            ScreenPoint = screenPoint;
            Phase = phase;
        }

        /// <summary>The cursor, in screen coordinates.</summary>
        public Point ScreenPoint { get; }

        public FluentTabDragPhase Phase { get; }
    }
}
