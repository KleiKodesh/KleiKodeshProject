//------------------------------------------------------------------------------
// Hand-maintained (mirrors PublicResXFileCodeGenerator output). Keep in sync with Strings.resx.
//------------------------------------------------------------------------------
namespace DocDesignTaskPane.Properties
{
    using System.Globalization;
    using System.Resources;

    public class Strings
    {
        static ResourceManager resourceMan;
        static CultureInfo resourceCulture;

        internal Strings() { }

        /// <summary>Reads English from the embedded "DocDesignTaskPane.Properties.Strings.en.resources" (no satellite dll).</summary>
        public static ResourceManager ResourceManager =>
            resourceMan ?? (resourceMan = new EmbeddedCultureResourceManager());

        public static CultureInfo Culture { get => resourceCulture; set => resourceCulture = value; }

        public static string SectionParagraph => ResourceManager.GetString("SectionParagraph", resourceCulture);
        public static string MinLineCount => ResourceManager.GetString("MinLineCount", resourceCulture);
        public static string TipFirstWordStyle => ResourceManager.GetString("TipFirstWordStyle", resourceCulture);
        public static string TipRemoveFirstWordStyle => ResourceManager.GetString("TipRemoveFirstWordStyle", resourceCulture);
        public static string TipHanging => ResourceManager.GetString("TipHanging", resourceCulture);
        public static string TipDoubleHanging => ResourceManager.GetString("TipDoubleHanging", resourceCulture);
        public static string TipRemoveHanging => ResourceManager.GetString("TipRemoveHanging", resourceCulture);
        public static string HangingWindowModeHack => ResourceManager.GetString("HangingWindowModeHack", resourceCulture);
        public static string HangingWindowModeClean => ResourceManager.GetString("HangingWindowModeClean", resourceCulture);
        public static string TipHangingWindowMode => ResourceManager.GetString("TipHangingWindowMode", resourceCulture);
        public static string HangingWindowCleanNote => ResourceManager.GetString("HangingWindowCleanNote", resourceCulture);
        public static string HangingWindowCleanUnavailable => ResourceManager.GetString("HangingWindowCleanUnavailable", resourceCulture);
        public static string TipCenterLastLine => ResourceManager.GetString("TipCenterLastLine", resourceCulture);
        public static string TipRemoveCenterLastLine => ResourceManager.GetString("TipRemoveCenterLastLine", resourceCulture);
        public static string CenterLastLineModeHack => ResourceManager.GetString("CenterLastLineModeHack", resourceCulture);
        public static string CenterLastLineModeClean => ResourceManager.GetString("CenterLastLineModeClean", resourceCulture);
        public static string TipCenterLastLineMode => ResourceManager.GetString("TipCenterLastLineMode", resourceCulture);
        public static string CenterLastLineCleanNote => ResourceManager.GetString("CenterLastLineCleanNote", resourceCulture);
        public static string CenterLastLineCleanUnavailable => ResourceManager.GetString("CenterLastLineCleanUnavailable", resourceCulture);
        public static string ApplyTo => ResourceManager.GetString("ApplyTo", resourceCulture);
        public static string SelectAll => ResourceManager.GetString("SelectAll", resourceCulture);
        public static string ChooseFirstWordStyle => ResourceManager.GetString("ChooseFirstWordStyle", resourceCulture);
        public static string TipChooseFirstWordStyle => ResourceManager.GetString("TipChooseFirstWordStyle", resourceCulture);
        public static string TipNewCharStyle => ResourceManager.GetString("TipNewCharStyle", resourceCulture);
        public static string NewStyle => ResourceManager.GetString("NewStyle", resourceCulture);
        public static string SectionColumns => ResourceManager.GetString("SectionColumns", resourceCulture);
        public static string TipAlignColumns => ResourceManager.GetString("TipAlignColumns", resourceCulture);
        public static string TipColumnsSettings => ResourceManager.GetString("TipColumnsSettings", resourceCulture);
        public static string TipFindUneven => ResourceManager.GetString("TipFindUneven", resourceCulture);
        public static string MaxSpaceBetween => ResourceManager.GetString("MaxSpaceBetween", resourceCulture);
        public static string SectionSpacing => ResourceManager.GetString("SectionSpacing", resourceCulture);
        public static string SpaceAfter => ResourceManager.GetString("SpaceAfter", resourceCulture);
        public static string SpaceBefore => ResourceManager.GetString("SpaceBefore", resourceCulture);
        public static string LineSpacing => ResourceManager.GetString("LineSpacing", resourceCulture);
        public static string WordSpacing => ResourceManager.GetString("WordSpacing", resourceCulture);
        public static string CharStretch => ResourceManager.GetString("CharStretch", resourceCulture);
        public static string CharScale => ResourceManager.GetString("CharScale", resourceCulture);
        public static string StepSize => ResourceManager.GetString("StepSize", resourceCulture);
        public static string TipReset => ResourceManager.GetString("TipReset", resourceCulture);
        public static string TipIncrease => ResourceManager.GetString("TipIncrease", resourceCulture);
        public static string TipDecrease => ResourceManager.GetString("TipDecrease", resourceCulture);
        public static string NoResults => ResourceManager.GetString("NoResults", resourceCulture);
        public static string NoResultsSearchFromStart => ResourceManager.GetString("NoResultsSearchFromStart", resourceCulture);
        public static string UndoAlignColumns => ResourceManager.GetString("UndoAlignColumns", resourceCulture);
        public static string StatusDone => ResourceManager.GetString("StatusDone", resourceCulture);
        public static string UndoResetTabs => ResourceManager.GetString("UndoResetTabs", resourceCulture);
        public static string UndoCenterLastLine => ResourceManager.GetString("UndoCenterLastLine", resourceCulture);
        public static string UndoHanging => ResourceManager.GetString("UndoHanging", resourceCulture);
        public static string UndoFirstWordStyle => ResourceManager.GetString("UndoFirstWordStyle", resourceCulture);
        public static string UndoRemoveFirstWordStyle => ResourceManager.GetString("UndoRemoveFirstWordStyle", resourceCulture);
        public static string NewStylePrompt => ResourceManager.GetString("NewStylePrompt", resourceCulture);
        public static string NewStyleTitle => ResourceManager.GetString("NewStyleTitle", resourceCulture);
        public static string StyleExistsFormat => ResourceManager.GetString("StyleExistsFormat", resourceCulture);
        public static string StyleCreatedFormat => ResourceManager.GetString("StyleCreatedFormat", resourceCulture);
        public static string StyleCreatedTitle => ResourceManager.GetString("StyleCreatedTitle", resourceCulture);
        public static string SectionHebrewNumbering => ResourceManager.GetString("SectionHebrewNumbering", resourceCulture);
        public static string AlignColumnsModeHack => ResourceManager.GetString("AlignColumnsModeHack", resourceCulture);
        public static string AlignColumnsModeClean => ResourceManager.GetString("AlignColumnsModeClean", resourceCulture);
        public static string TipAlignColumnsMode => ResourceManager.GetString("TipAlignColumnsMode", resourceCulture);
        public static string HebNumEnabled => ResourceManager.GetString("HebNumEnabled", resourceCulture);
        public static string TipHebNumEnabled => ResourceManager.GetString("TipHebNumEnabled", resourceCulture);
        public static string HebNumUnavailable => ResourceManager.GetString("HebNumUnavailable", resourceCulture);
        public static string HebNumMarks => ResourceManager.GetString("HebNumMarks", resourceCulture);
        public static string HebNumMarksNone => ResourceManager.GetString("HebNumMarksNone", resourceCulture);
        public static string HebNumMarksUnicode => ResourceManager.GetString("HebNumMarksUnicode", resourceCulture);
        public static string HebNumMarksAscii => ResourceManager.GetString("HebNumMarksAscii", resourceCulture);
        public static string HebNumFootnoteMarksNone => ResourceManager.GetString("HebNumFootnoteMarksNone", resourceCulture);
        public static string HebNumTaboo => ResourceManager.GetString("HebNumTaboo", resourceCulture);
        public static string HebNumTabooOff => ResourceManager.GetString("HebNumTabooOff", resourceCulture);
        public static string HebNumTabooCommon => ResourceManager.GetString("HebNumTabooCommon", resourceCulture);
        public static string HebNumTabooFull => ResourceManager.GetString("HebNumTabooFull", resourceCulture);
        public static string HebNumThousands => ResourceManager.GetString("HebNumThousands", resourceCulture);
        public static string HebNumThousandsGeresh => ResourceManager.GetString("HebNumThousandsGeresh", resourceCulture);
        public static string HebNumThousandsGereshSpace => ResourceManager.GetString("HebNumThousandsGereshSpace", resourceCulture);
        public static string HebNumThousandsDrop => ResourceManager.GetString("HebNumThousandsDrop", resourceCulture);
        public static string HebNumThousandsWord => ResourceManager.GetString("HebNumThousandsWord", resourceCulture);
        public static string HebNumThousandsTav => ResourceManager.GetString("HebNumThousandsTav", resourceCulture);
        public static string HebNumAlphabetic => ResourceManager.GetString("HebNumAlphabetic", resourceCulture);
        public static string HebNumAlphaWord => ResourceManager.GetString("HebNumAlphaWord", resourceCulture);
        public static string HebNumAlphaGematria => ResourceManager.GetString("HebNumAlphaGematria", resourceCulture);
        public static string FtnColumnsTitle => ResourceManager.GetString("FtnColumnsTitle", resourceCulture);
        public static string FtnGapEnabled => ResourceManager.GetString("FtnGapEnabled", resourceCulture);
        public static string TipFtnGapEnabled => ResourceManager.GetString("TipFtnGapEnabled", resourceCulture);
        public static string FtnGapPoints => ResourceManager.GetString("FtnGapPoints", resourceCulture);
        public static string FtnLayoutUnavailable => ResourceManager.GetString("FtnLayoutUnavailable", resourceCulture);
        public static string FtnGapNote => ResourceManager.GetString("FtnGapNote", resourceCulture);
        public static string SectionFootnotes => ResourceManager.GetString("SectionFootnotes", resourceCulture);
        public static string FtnRunInTitle => ResourceManager.GetString("FtnRunInTitle", resourceCulture);
        public static string FtnRunIn => ResourceManager.GetString("FtnRunIn", resourceCulture);
        public static string TipFtnRunIn => ResourceManager.GetString("TipFtnRunIn", resourceCulture);
        public static string FtnRunInUpdate => ResourceManager.GetString("FtnRunInUpdate", resourceCulture);
        public static string TipFtnRunInUpdate => ResourceManager.GetString("TipFtnRunInUpdate", resourceCulture);
        public static string FtnRunInNote => ResourceManager.GetString("FtnRunInNote", resourceCulture);
    }
}
