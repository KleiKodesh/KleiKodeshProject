namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// Keeps row ids unique across the primary seforim.db (slot 0) and every extra library
    /// ATTACHed beside it. A library keeps its own ids inside its file; the global id is computed
    /// at run time from the library's persisted slot (see
    /// <see cref="KitveiHakodesh.Core.Settings.SeforimDbAdditionalLibraries"/>). Nothing is written
    /// into any database file.
    ///
    /// Two ranges, because the ids differ in size:
    ///   - book and category ids are small in every library (thousands), so they stay int32:
    ///     slot * <see cref="SmallIdBand"/> + local id.
    ///   - line and TOC-entry ids can be huge (one published library stores
    ///     bookId * 1,048,576 + lineIndex, up to ten billion), so they are int64:
    ///     (slot &lt;&lt; <see cref="LargeIdShift"/>) + local id.
    ///
    /// Slot 0 is the primary library and its ids are returned UNCHANGED in both ranges, so every
    /// bookmark, annotation and deep link saved before this feature keeps meaning what it meant.
    /// </summary>
    internal static class SeforimDbLibraryId
    {
        /// <summary>Width of one library's band of book/category ids.</summary>
        public const int SmallIdBand = 50_000_000;

        /// <summary>Highest slot whose whole small-id band fits in int32 (41).</summary>
        public const int MaxSlot = (int.MaxValue - (SmallIdBand - 1)) / SmallIdBand;

        /// <summary>A library's line/TOC ids are shifted up by slot &lt;&lt; this (2^40 = 1.09e12;
        /// 41 slots stay far below 2^53, so the ids are exact in JavaScript too).</summary>
        public const int LargeIdShift = 40;

        /// <summary>Largest local line/TOC id a library may use; a bigger one would reach the next band.</summary>
        public const long MaxLargeLocalId = (1L << LargeIdShift) - 1;

        /// <summary>Global book/category id of a library's local id.</summary>
        public static int ToGlobalSmall(int slot, int localId) =>
            slot == 0 ? localId : slot * SmallIdBand + localId;

        /// <summary>Slot and local id of a global book/category id.</summary>
        public static (int Slot, int LocalId) ResolveSmall(int globalId)
        {
            if (globalId < SmallIdBand) return (0, globalId);
            int slot = globalId / SmallIdBand;
            return (slot, globalId - slot * SmallIdBand);
        }

        /// <summary>Global line/TOC id of a library's local id.</summary>
        public static long ToGlobalLarge(int slot, long localId) =>
            slot == 0 ? localId : ((long)slot << LargeIdShift) + localId;

        /// <summary>Slot and local id of a global line/TOC id.</summary>
        public static (int Slot, long LocalId) ResolveLarge(long globalId)
        {
            if (globalId < (1L << LargeIdShift)) return (0, globalId);
            int slot = (int)(globalId >> LargeIdShift);
            return (slot, globalId - ((long)slot << LargeIdShift));
        }
    }
}
