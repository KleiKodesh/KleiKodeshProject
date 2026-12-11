using System.Windows;
using System.Windows.Controls;

namespace DocDesignTaskPane.UI
{
    /// <summary>
    /// A dismissible warning caption at the bottom of the pane. Visible while <see cref="Show"/> and
    /// <see cref="InSection"/> are true and the user has not closed it; closing lasts until <see cref="Show"/> turns off and on again.
    /// </summary>
    public class WarningCard : ContentControl
    {
        public static readonly DependencyProperty ShowProperty = DependencyProperty.Register(
            nameof(Show), typeof(bool), typeof(WarningCard), new PropertyMetadata(false, OnStateChanged));

        public static readonly DependencyProperty IsDismissedProperty = DependencyProperty.Register(
            nameof(IsDismissed), typeof(bool), typeof(WarningCard), new PropertyMetadata(false, OnStateChanged));

        /// <summary>True while the warning's own tab is open.</summary>
        public static readonly DependencyProperty InSectionProperty = DependencyProperty.Register(
            nameof(InSection), typeof(bool), typeof(WarningCard), new PropertyMetadata(true, OnStateChanged));

        /// <summary>True = error (red); false = caution (amber).</summary>
        public static readonly DependencyProperty IsErrorProperty = DependencyProperty.Register(
            nameof(IsError), typeof(bool), typeof(WarningCard), new PropertyMetadata(false));

        public bool Show { get => (bool)GetValue(ShowProperty); set => SetValue(ShowProperty, value); }
        public bool IsDismissed { get => (bool)GetValue(IsDismissedProperty); set => SetValue(IsDismissedProperty, value); }
        public bool InSection { get => (bool)GetValue(InSectionProperty); set => SetValue(InSectionProperty, value); }
        public bool IsError { get => (bool)GetValue(IsErrorProperty); set => SetValue(IsErrorProperty, value); }

        public WarningCard()
        {
            Visibility = Visibility.Collapsed;
        }

        public void Dismiss() => IsDismissed = true;

        static void OnStateChanged(DependencyObject d, DependencyPropertyChangedEventArgs e)
        {
            var card = (WarningCard)d;
            if (e.Property == ShowProperty && !(bool)e.NewValue)
                card.IsDismissed = false;
            card.Visibility = card.Show && card.InSection && !card.IsDismissed ? Visibility.Visible : Visibility.Collapsed;
        }
    }
}
