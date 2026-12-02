using Microsoft.Office.Interop.Word;
using RegexFindTaskPane.Search;
using System.Collections.Generic;

namespace RegexFindTaskPane.Helpers
{
    public class WordService : IWordService
    {
        public Application Application => Vsto.Application;
        public Document ActiveDocument => Vsto.ActiveDocument;
        public Selection Selection => Vsto.Selection;

        public int GetStylesCount()
        {
            try { return ActiveDocument?.Styles.Count ?? -1; }
            catch { return -1; }
        }

        public void LoadStyleNames(System.Action<List<string>> done)
        {
            var doc = ActiveDocument;
            if (doc == null) { done(new List<string>()); return; }

            var names = new List<string>();
            KleiKodesh.Helpers.ChunkedStyleWalk.Run(doc,
                s => { if (s.InUse) names.Add(s.NameLocal); },
                completed => done(completed ? names : null));
        }
    }
}
