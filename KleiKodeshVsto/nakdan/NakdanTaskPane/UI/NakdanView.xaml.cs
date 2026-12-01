using NakdanTaskPane.Core;
using NakdanTaskPane.Helpers;
using NakdanTaskPane.WdStyles;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Threading;

namespace NakdanTaskPane.UI
{
    // ═══════════════════════════════════════════════════════════
    //  NAKDAN VIEW — code-behind
    //
    //  The ViewModel is created in XAML (NakdanView.xaml).
    //  The code-behind sets up the Vsto helper and style refresh.
    //
    //  Usage in KeliKodeshRibbon.cs:
    //      var nakdan = new NakdanView(Globals.ThisAddIn.Application, Globals.Factory);
    //      WpfTaskPane.Show("Nakdan", () => nakdan, "נקדן דיקטה");
    // ═══════════════════════════════════════════════════════════
    public partial class NakdanView : UserControl
    {
        /// <summary>
        /// Production constructor — called from VSTO ribbon with live Word objects.
        /// </summary>
        public NakdanView(
            Microsoft.Office.Interop.Word.Application app,
            Microsoft.Office.Tools.Word.ApplicationFactory factory)
        {
            VstoHelper.Application = app;
            VstoHelper.ApplicationFactory = factory;
            InitializeComponent();
            SetupStyleRefresh();
        }

        /// <summary>
        /// Demo constructor — no Word objects needed.
        /// VstoHelper stays null; all style loading will no-op gracefully.
        /// </summary>
        public NakdanView()
        {
            InitializeComponent();
            SetupStyleRefresh();
        }

        void SetupStyleRefresh()
        {
            Loaded += OnLoaded;
            PreviewKeyDown += OnPreviewKeyDown;

            // Refresh styles when control becomes visible — deferred so it doesn't
            // block the visibility transition itself
            IsVisibleChanged += (_, e) =>
            {
                if ((bool)e.NewValue && DataContext is NakdanViewModel vm)
                    Dispatcher.BeginInvoke(new System.Action(() =>
                    {
                        vm.RefreshActiveStylesAction();
                    }), DispatcherPriority.ApplicationIdle);
            };

            // Refresh styles when control gets focus — deferred
            IgnoreStylesPopup.Opened += (_, __) =>
            {
                if (DataContext is NakdanViewModel vm)
                    Dispatcher.BeginInvoke(new System.Action(() =>
                    {
                        vm.RefreshActiveStylesAction();
                    }), DispatcherPriority.ApplicationIdle);
            };
        }

        // Ctrl+Left / Ctrl+Right: move the Word selection word by word, like Word,
        // then show the new word's suggestions (done inside MoveToAdjacentWord).
        // Pane text inputs keep their own caret behaviour.
        void OnPreviewKeyDown(object sender, KeyEventArgs e)
        {
            if (e.Key != Key.Left && e.Key != Key.Right) return;
            if (Keyboard.Modifiers != ModifierKeys.Control) return;
            if (e.OriginalSource is TextBox || e.OriginalSource is ComboBox) return;
            if (DataContext is NakdanViewModel vm && vm.MoveToAdjacentWord(e.Key == Key.Right))
                e.Handled = true;
        }

        void OnLoaded(object sender, RoutedEventArgs e)
        {
            Loaded -= OnLoaded;

            // Defer all Word COM initialization until after the first frame is rendered.
            // ApplicationIdle fires only when the dispatcher queue is empty — the control
            // is fully painted before any COM calls begin.
            Dispatcher.BeginInvoke(new System.Action(() =>
            {
                if (DataContext is NakdanViewModel vm)
                    vm.RefreshActiveStylesAction();
            }), DispatcherPriority.ApplicationIdle);
        }

        /// <summary>Credit links open in the default browser.</summary>
        private void OnCreditLink(object sender, System.Windows.Navigation.RequestNavigateEventArgs e)
        {
            try
            {
                System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(e.Uri.AbsoluteUri) { UseShellExecute = true });
            }
            catch (System.Exception ex)
            {
                System.Diagnostics.Trace.WriteLine("Nakdan credit link failed: " + ex);
            }
            e.Handled = true;
        }
    }
}
