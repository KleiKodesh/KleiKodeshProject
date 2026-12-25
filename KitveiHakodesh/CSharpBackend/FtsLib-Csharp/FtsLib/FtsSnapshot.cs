namespace FtsLib
{
    /// <summary>The index snapshot a search read (<see cref="Index.FtsSeforimIndex.Search"/>).</summary>
    public readonly struct FtsSnapshot
    {
        public FtsSnapshot(string stamp, bool restarted) { Stamp = stamp; Restarted = restarted; }

        /// <summary>The snapshot's identity: another after every commit or merge. A hit's index position names its
        /// line within one stamp only.</summary>
        public string Stamp { get; }

        /// <summary>The caller's held results came from another snapshot: this search runs from the start and
        /// skips nothing, and the caller drops what it held.</summary>
        public bool Restarted { get; }
    }
}
