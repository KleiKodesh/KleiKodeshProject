namespace FtsLib
{
    /// <summary>The index snapshot a search read (<see cref="Index.FtsSeforimIndex.Search"/>).</summary>
    public readonly struct FtsSnapshot
    {
        public FtsSnapshot(string stamp, bool restarted, byte[] matcher) { Stamp = stamp; Restarted = restarted; Matcher = matcher; }

        /// <summary>The snapshot's identity: another after every commit or merge. A hit's index position names its
        /// line within one stamp only.</summary>
        public string Stamp { get; }

        /// <summary>The caller's held results came from another snapshot: this search runs from the start and
        /// skips nothing, and the caller drops what it held.</summary>
        public bool Restarted { get; }

        /// <summary>The search's matcher as bytes: with it a hit's window and marks are read off its line's text later,
        /// with no index and no search (the engine's <c>Highlighter</c>). Null when the query can match nothing.</summary>
        public byte[] Matcher { get; }
    }
}
