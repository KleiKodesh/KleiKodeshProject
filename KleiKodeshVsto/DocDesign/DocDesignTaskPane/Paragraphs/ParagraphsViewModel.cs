using Microsoft.Office.Interop.Word;
using System;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using System.Linq;
using System.Windows.Threading;
using DocDesignTaskPane.Helpers;
using WpfLib.ViewModels;

namespace DocDesignTaskPane.Paragraphs
{
    public class ParagraphsViewModel : ViewModelBase
    {
        public class ActiveStyle : ViewModelBase
        {
            bool _apply;
            public string Name { get; set; }
            public bool Apply
            {
                get => _apply;
                set => SetProperty(ref _apply, value);
            }
        }

        int _firstWordMinLineCount = Math.Max(1, DocDesignSettings.GetInt(nameof(FirstWordMinLineCount), 1));
        int _hangingMinLineCount = Math.Max(2, DocDesignSettings.GetInt(nameof(HangingMinLineCount), 2));
        int _centerLastLineMinLineCount = Math.Max(2, DocDesignSettings.GetInt(nameof(CenterLastLineMinLineCount), 2));
        ObservableCollection<ActiveStyle> _activeStyles = new ObservableCollection<ActiveStyle>();
        bool? _checkAllStyles;

        public int FirstWordMinLineCount { get => _firstWordMinLineCount; set { if (SetProperty(ref _firstWordMinLineCount, Math.Max(1, value))) DocDesignSettings.Save(nameof(FirstWordMinLineCount), _firstWordMinLineCount); } }
        public int HangingMinLineCount { get => _hangingMinLineCount; set { if (SetProperty(ref _hangingMinLineCount, Math.Max(2, value))) DocDesignSettings.Save(nameof(HangingMinLineCount), _hangingMinLineCount); } }
        public int CenterLastLineMinLineCount { get => _centerLastLineMinLineCount; set { if (SetProperty(ref _centerLastLineMinLineCount, Math.Max(2, value))) DocDesignSettings.Save(nameof(CenterLastLineMinLineCount), _centerLastLineMinLineCount); } }
        // Center-last-line method: 0 = tab hack (any Word), 1 = clean via the centerlast patch (needs this add-in).
        public IList<string> CenterLastLineModes { get; } = new[] { Properties.Strings.CenterLastLineModeHack, Properties.Strings.CenterLastLineModeClean };
        public int CenterLastLineMode
        {
            get => CenterLastLinePatch.CenterLastLineFix.Mode;
            set
            {
                if (value < 0 || value == CenterLastLinePatch.CenterLastLineFix.Mode) return;
                CenterLastLinePatch.CenterLastLineFix.Mode = value;   // saves and switches the hook
                OnPropertyChanged(nameof(CenterLastLineMode));
                OnPropertyChanged(nameof(CenterLastLineIsClean));
                OnPropertyChanged(nameof(CenterLastLineCleanUnavailable));
            }
        }
        // Window method: 0 = line-break hack (any Word), 1 = clean via the hangwin patch (needs this add-in).
        public IList<string> HangingWindowModes { get; } = new[] { Properties.Strings.HangingWindowModeHack, Properties.Strings.HangingWindowModeClean };
        public int HangingWindowMode
        {
            get => HangingWindowPatch.HangingWindowFix.Mode;
            set
            {
                if (value < 0 || value == HangingWindowPatch.HangingWindowFix.Mode) return;
                HangingWindowPatch.HangingWindowFix.Mode = value;   // saves and switches the hook
                OnPropertyChanged(nameof(HangingWindowMode));
                OnPropertyChanged(nameof(HangingWindowIsClean));
                OnPropertyChanged(nameof(HangingWindowCleanUnavailable));
            }
        }
        public bool HangingWindowIsClean => HangingWindowMode == HangingWindowPatch.HangingWindowFix.ModeClean;
        public bool HangingWindowCleanUnavailable => HangingWindowIsClean && !HangingWindowPatch.HangingWindowFix.IsActive;
        public bool CenterLastLineIsClean => CenterLastLineMode == CenterLastLinePatch.CenterLastLineFix.ModeClean;
        public bool CenterLastLineCleanUnavailable => CenterLastLineIsClean && !CenterLastLinePatch.CenterLastLineFix.IsActive;
        public bool? CheckAllStyles { get => _checkAllStyles; set { if (SetProperty(ref _checkAllStyles, value)) CheckAllChanged(value); } }
        public ObservableCollection<ActiveStyle> ActiveStyles { get => _activeStyles; set => SetProperty(ref _activeStyles, value); }
        public bool RefreshStyles { set => RefreshActiveStylesAction(); }

        int _lastSeenStylesCount = -1;
        string _lastSeenDocName;

        /// <summary>
        /// Two COM reads (Styles.Count and the document name) that say whether
        /// the style set could have changed since the last full refresh. The
        /// focus-return refresh gates on this so it usually costs two calls
        /// instead of enumerating every style. The document name is part of the
        /// stamp because a popped-out pane follows the user across documents,
        /// and two documents easily share a style count. Count misses two rarer
        /// changes - a rename, and a style newly IN USE - which the ungated
        /// refreshes (pane shown, styles-picker opened) still catch.
        /// </summary>
        public bool StylesLookChanged()
        {
            try
            {
                var doc = Vsto.ActiveDocument;
                if (doc == null) return false;
                return doc.Styles.Count != _lastSeenStylesCount || doc.Name != _lastSeenDocName;
            }
            catch { return true; }
        }

        // Resolve selected style names back to COM Style objects at apply-time.
        // Use doc.Styles[name] — direct name lookup, no full scan.
        List<Style> ValidStyles
        {
            get
            {
                var doc = Vsto.ActiveDocument;
                if (doc == null) return new List<Style>();
                var result = new List<Style>();
                foreach (var entry in ActiveStyles)
                {
                    if (!entry.Apply) continue;
                    try { result.Add(doc.Styles[entry.Name]); }
                    catch { } // style may have been deleted since last refresh
                }
                return result;
            }
        }

        // SubClasses
        public CenterLastLine CenterLastLine { get; } = new CenterLastLine();
        public FirstWordStyle FirstWordStyle { get; } = new FirstWordStyle();
        public FirstWordHanging FirstWordHanging { get; } = new FirstWordHanging();

        // Apply Commands
        public RelayCommand ApplyFirstWordStyleCommand => new RelayCommand(() => FirstWordStyle.Apply(ValidStyles, FirstWordMinLineCount));
        public RelayCommand ApplyFirstWordHangingCommand => new RelayCommand(() => FirstWordHanging.Apply(ValidStyles, HangingMinLineCount));
        public RelayCommand ApplyDoubleFirstWordHangingCommand => new RelayCommand(() => FirstWordHanging.DoubleWindow(ValidStyles, HangingMinLineCount));
        public RelayCommand ApplyCenterLastLineCommand => new RelayCommand(() => CenterLastLine.Apply(ValidStyles, CenterLastLineMinLineCount));

        // Remove Commands
        public RelayCommand RemoveFirstWordHangingCommand => new RelayCommand(() => FirstWordHanging.Remove());
        public RelayCommand RemoveFirstWordStyleCommand => new RelayCommand(() => FirstWordStyle.Remove());
        public RelayCommand RemoveCenterLastLineCommand => new RelayCommand(() => CenterLastLine.Remove());

        readonly object _refreshLock = new object();
        bool _refreshInProgress = false;

        public ParagraphsViewModel()
        {
            // Initial style load is deferred to ApplicationIdle by the View
        }

        public void RefreshActiveStylesAction()
        {
            // COM (Word Styles) must be accessed on the STA/UI thread — no Task.Run.
            // Guard against re-entrant calls (e.g. IsVisible + GotFocus firing together).
            if (_refreshInProgress) return;
            _refreshInProgress = true;

            var doc = Vsto.ActiveDocument;
            if (doc == null) { _refreshInProgress = false; return; }

            try
            {
                _lastSeenStylesCount = doc.Styles.Count;
                _lastSeenDocName = doc.Name;
            }
            catch { }

            // The walk runs in short slices (Word stays responsive); the flag stays set until it ends.
            // Collect (name, builtIn) per in-use style, apply once at the end.
            var found = new List<KeyValuePair<string, bool>>();
            KleiKodesh.Helpers.ChunkedStyleWalk.Run(doc,
                s => { if (s.InUse) found.Add(new KeyValuePair<string, bool>(s.NameLocal.ToLower(), s.BuiltIn)); },
                completed =>
                {
                    try { if (completed) ApplyFoundStyles(found); }
                    finally { _refreshInProgress = false; }

                    // The document may have changed while the walk ran; a refresh asked for then was dropped by the flag.
                    if (StylesLookChanged()) RefreshActiveStylesAction();
                });
        }

        void ApplyFoundStyles(List<KeyValuePair<string, bool>> found)
        {
            {
                var fetchedNames = new HashSet<string>();
                var existingNames = new HashSet<string>(ActiveStyles.Select(s => s.Name));

                foreach (var entry in found)
                {
                    string name = entry.Key;
                    fetchedNames.Add(name);
                    if (!existingNames.Contains(name))
                    {
                        ActiveStyles.Add(new ActiveStyle
                        {
                            Name = name,
                            Apply = !(entry.Value && (name.StartsWith("head") || name.StartsWith("כותר")))
                        });
                    }
                }

                // Remove styles no longer in the doc
                for (int i = ActiveStyles.Count - 1; i >= 0; i--)
                {
                    if (!fetchedNames.Contains(ActiveStyles[i].Name))
                        ActiveStyles.RemoveAt(i);
                }

                CheckAllStyles = ActiveStyles.All(s => s.Apply) ? true
                               : ActiveStyles.All(s => !s.Apply) ? false
                               : (bool?)null;
            }
        }

        void CheckAllChanged(bool? value)
        {
            foreach (var entry in ActiveStyles) entry.Apply = value ?? false;
        }
    }
}
