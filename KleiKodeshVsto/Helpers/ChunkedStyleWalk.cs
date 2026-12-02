using System;
using System.Collections;
using System.Diagnostics;
using System.Windows.Threading;
using Word = Microsoft.Office.Interop.Word;

namespace KleiKodesh.Helpers
{
    /// <summary>
    /// Walks doc.Styles in short slices on the UI thread instead of in one block.
    ///
    /// Creating the ~400 Style objects costs about 3-4 ms each (measured: enumerating
    /// alone is most of the walk; Style.InUse adds ~1 ms; IEnumVARIANT batching and
    /// an index loop do not help; no bulk API exists). Done in one go that is a 2-4 s
    /// freeze of Word. The calls stay on Word's UI thread - Office does not support
    /// them from another thread - but each slice yields to input and painting, so Word
    /// and the pane stay usable while the list fills in.
    ///
    /// The exact Style.InUse semantics are the caller's; this only hands over each Style.
    /// </summary>
    internal static class ChunkedStyleWalk
    {
        const int SliceMs = 25;

        /// <summary>
        /// Visits every style of <paramref name="doc"/>, then calls <paramref name="done"/> with true.
        /// If a COM read of the collection itself fails (document closed mid-walk), done(false)
        /// is called and the caller should keep its previous list. A failure inside
        /// <paramref name="visit"/> skips that style, like the old per-style try/catch.
        /// Must be called on the UI thread.
        /// </summary>
        internal static void Run(Word.Document doc, Action<Word.Style> visit, Action<bool> done)
        {
            IEnumerator styles;
            try { styles = doc.Styles.GetEnumerator(); }
            catch { done(false); return; }

            var dispatcher = Dispatcher.CurrentDispatcher;
            Action slice = null;
            slice = () =>
            {
                var clock = Stopwatch.StartNew();
                bool finished = false;
                try
                {
                    while (clock.ElapsedMilliseconds < SliceMs)
                    {
                        if (!styles.MoveNext()) { finished = true; break; }
                        try { visit((Word.Style)styles.Current); } catch { }
                    }
                }
                catch { done(false); return; }

                // Outside the try: an exception thrown by done must not be mistaken for a failed read and call done again.
                if (finished) { done(true); return; }

                // Background: below input and rendering, so a click or keystroke is never queued behind the walk.
                dispatcher.BeginInvoke(slice, DispatcherPriority.Background);
            };
            slice();
        }
    }
}
