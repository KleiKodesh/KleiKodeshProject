using Microsoft.Office.Interop.Word;
using DocDesignTaskPane.Helpers;
using WpfLib.ViewModels;

namespace DocDesignTaskPane.Columns
{
    public class ColumnsViewModel : ViewModelBase
    {
        public AlignColumns AlignColumns { get; } = new AlignColumns();
        public RelayCommand AlignColumnsCommand => new RelayCommand(() => AlignColumns.Apply());
        public RelayCommand OpenColumnsDialogCommand => new RelayCommand(() => Vsto.Application.Dialogs[WdWordDialog.wdDialogFormatColumns].Show());
        public RelayCommand FindNextUnevenColumnsCommand => new RelayCommand(() => AlignColumns.FindNext());

        public System.Collections.Generic.IList<string> AlignColumnsModes { get; } =
            new[] { Properties.Strings.AlignColumnsModeHack, Properties.Strings.AlignColumnsModeClean };

        public int AlignColumnsMode
        {
            get => VerticalJustifyPatch.VerticalJustifyFix.Mode;
            set
            {
                if (value < 0 || value == VerticalJustifyPatch.VerticalJustifyFix.Mode) return;
                VerticalJustifyPatch.VerticalJustifyFix.Mode = value;
                OnPropertyChanged(nameof(AlignColumnsMode));
            }
        }

        public ColumnsViewModel()
        {

        }
    }
}
