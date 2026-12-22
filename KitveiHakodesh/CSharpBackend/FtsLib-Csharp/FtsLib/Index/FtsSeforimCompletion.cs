using KitveiHakodesh.Search;
using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;

namespace FtsLib.Index
{
    public sealed partial class FtsSeforimIndex
    {
        /// <summary>
        /// Starts an autocomplete typing run over the library index (the engine's
        /// <see cref="CompletionSession"/>): null when the index is not built. One run per editor;
        /// dispose it when the editor closes or its places change.
        /// </summary>
        public LibraryCompletion OpenCompletion(CompletionOptions options)
        {
            if (!IsBuilt) return null;
            var engine = Engine();
            long generation;
            lock (_lock) generation = _generation;
            return new LibraryCompletion(engine.Completion(options), _openCorpus, this, generation);
        }

        long _generation;   // bumped each time the engine is opened or reloaded on a new index

        /// <summary>True when the index changed (rebuilt, updated) since the run opened: its
        /// snapshot is old, open a new run.</summary>
        internal bool IsCurrent(long generation)
        {
            if (IsBuilt) Engine();   // reloads when the index changed on disk
            lock (_lock) return generation == _generation;
        }
    }

    /// <summary>
    /// One autocomplete typing run: the engine matches, this feeds it the texts of the few lines
    /// it asks for, read from the library through the corpus. Every call is bounded: the engine's
    /// line and work limits, and the caller's cancel token (a new keystroke cancels the call
    /// before it, as VS Code does). Not thread-safe: one call at a time.
    /// </summary>
    public sealed class LibraryCompletion : IDisposable
    {
        readonly CompletionSession _session;
        readonly Func<IFtsCorpus> _openCorpus;

        readonly FtsSeforimIndex _index;
        readonly long _generation;

        internal LibraryCompletion(CompletionSession session, Func<IFtsCorpus> openCorpus, FtsSeforimIndex index, long generation)
        {
            _session = session;
            _openCorpus = openCorpus;
            _index = index;
            _generation = generation;
        }

        /// <summary>False when the index changed since this run opened (open a new one).</summary>
        public bool IsCurrent(FtsSeforimIndex index) => ReferenceEquals(index, _index) && _index.IsCurrent(_generation);

        /// <summary>
        /// The continuation of <paramref name="textBeforeCaret"/> (from the paragraph's or the last
        /// sentence's start), or null: nothing yet, more than one continuation, or too common so
        /// far. A paused match goes on in the same call until it ends or <paramref name="ct"/> is
        /// cancelled (throws <see cref="OperationCanceledException"/>).
        /// </summary>
        public Completion Complete(string textBeforeCaret, CancellationToken ct = default)
        {
            _session.SetText(textBeforeCaret ?? "");
            IFtsCorpus corpus = null;
            try
            {
                while (true)
                {
                    var step = _session.Next(ct);
                    switch (step.Kind)
                    {
                        case CompletionStepKind.Found:
                            return step.Completion;
                        case CompletionStepKind.Paused:
                            continue;
                        case CompletionStepKind.NeedTexts:
                            corpus ??= _openCorpus();
                            var texts = new Dictionary<long, string>();
                            foreach (var (id, text, _) in corpus.FetchDocuments(step.LineIds.OrderBy(i => i)))
                                texts[id] = text;
                            ct.ThrowIfCancellationRequested();
                            // a line the library no longer has is given as null: it holds nothing
                            _session.AddTexts(step.LineIds.Select(id => (id, texts.TryGetValue(id, out var t) ? t : null)));
                            continue;
                        default:
                            return null;
                    }
                }
            }
            finally
            {
                corpus?.Dispose();
            }
        }

        public void Dispose() => _session.Dispose();
    }
}
