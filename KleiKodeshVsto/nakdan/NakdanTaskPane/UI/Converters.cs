using NakdanTaskPane.Core;
using System;
using System.Globalization;
using System.Windows;
using System.Windows.Data;

namespace NakdanTaskPane.UI
{
    // ═══════════════════════════════════════════════════════════
    //  COLOR → COLOR WITH OPACITY
    //  Applies 55% opacity to a color for section labels.
    //  Used in XAML:
    //    <local:OpacityConverter x:Key="OpacityConverter"/>
    //    Foreground="{Binding Foreground, RelativeSource={RelativeSource AncestorType=UserControl}, Converter={StaticResource OpacityConverter}}"
    // ═══════════════════════════════════════════════════════════
    public class OpacityConverter : IValueConverter
    {
        public object Convert(object value, Type targetType,
                              object parameter, CultureInfo culture)
        {
            if (value is System.Windows.Media.SolidColorBrush brush)
            {
                var color = brush.Color;
                color.A = (byte)(color.A * 0.55);
                return new System.Windows.Media.SolidColorBrush(color);
            }
            return value;
        }

        public object ConvertBack(object value, Type targetType,
                                  object parameter, CultureInfo culture)
            => Binding.DoNothing;
    }
}
