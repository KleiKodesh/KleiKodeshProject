#nullable enable
using System;
using System.Collections.Generic;

namespace FtsLib.Index
{
    // A copy of the engine's SectionScopeKeys (Otzaria/SeforimSearchEngine,
    // kitveihakodesh/lib/SeforimDbReading/SeforimDbSectionScopes.cs, engine aad0ed8), unchanged but for
    // "internal". Since engine 4338336 the binding's writer stores the scope key it is given and computes none,
    // so FtsSeforimIndex's build applies the rule its writer used to apply. A copy, not a reference to
    // KitveiHakodesh.SeforimDbReading, so FtsLib's net48 and AOT legs take no further project; keep it in step.

    /// <summary>
    /// The scope key of each seforim.db line a writer is fed (same-section search: the lines
    /// sharing a key form one scope). The engine stores the key it is given and computes none
    /// (C ABI 44): this is the host's section rule (Otzaria's sections), one state machine per
    /// writer, fed in feed order. A new scope starts at each heading line (text starting with
    /// <c>&lt;h</c>); a plain line continues its group's last scope; a line with an anchor (a
    /// footnote) takes its anchor's scope. The two index lookups (the writer's last commit:
    /// <c>SeforimIndexWriter.ScopeOf</c> / <c>ScopeBefore</c>) are injected.
    /// Use: <c>line.ScopeKey = rule.Next(...)</c>, <c>writer.Add(line)</c>, then
    /// <see cref="Accept"/>; <see cref="GroupDeleted"/> after <c>DeleteBook</c>, <see cref="Reset"/>
    /// after a rollback.
    /// </summary>
    internal sealed class SectionScopeKeys
    {
        private readonly Func<long, long?> _scopeOf;
        private readonly Func<long, long, long?> _scopeBefore;

        private bool _hasLast;
        private long _lastGroup;
        private long _lastKey;
        private Dictionary<long, long> _current = new Dictionary<long, long>();
        private Dictionary<long, long> _previous = new Dictionary<long, long>();
        private bool _started;
        private readonly HashSet<long> _deleted = new HashSet<long>();

        /// <param name="scopeOf">The stored scope key of a line id as of the last commit, or null.</param>
        /// <param name="scopeBefore">The stored scope key of the group's line with the greatest sort
        /// value below the given one as of the last commit, or null.</param>
        public SectionScopeKeys(Func<long, long?> scopeOf, Func<long, long, long?> scopeBefore)
        {
            _scopeOf = scopeOf ?? throw new ArgumentNullException(nameof(scopeOf));
            _scopeBefore = scopeBefore ?? throw new ArgumentNullException(nameof(scopeBefore));
        }

        private long _pendingId, _pendingGroup, _pendingKey;
        private bool _pendingAnchor, _pendingNewGroup;

        /// <summary>The key of the next line fed. <paramref name="given"/> (the caller's own key)
        /// is returned as is and recorded exactly as a computed key. Nothing is recorded until
        /// <see cref="Accept"/>: a line the engine refuses leaves the rule as it was.</summary>
        public long Next(long id, long group, long sort, string? text, long? anchor, long? given = null)
        {
            bool newGroup = !_hasLast || _lastGroup != group;
            long key;
            if (given.HasValue)
            {
                key = given.Value;
            }
            else if (anchor.HasValue)
            {
                // a new group: the current map becomes the previous one, the new current is empty
                bool known = newGroup
                    ? _current.TryGetValue(anchor.Value, out key)
                    : _current.TryGetValue(anchor.Value, out key) || _previous.TryGetValue(anchor.Value, out key);
                if (!known) key = _scopeOf(anchor.Value) ?? id;
            }
            else if (IsHeading(text))
            {
                key = id;
            }
            else if (!newGroup)
            {
                key = _lastKey;
            }
            else if (!_started && !_deleted.Contains(group))
            {
                key = _scopeBefore(group, sort) ?? id;
            }
            else
            {
                key = id;
            }
            _pendingId = id;
            _pendingGroup = group;
            _pendingKey = key;
            _pendingAnchor = anchor.HasValue;
            _pendingNewGroup = newGroup;
            return key;
        }

        /// <summary>The line of the last <see cref="Next"/> was queued: record it.</summary>
        public void Accept()
        {
            if (_pendingNewGroup)
            {
                var freed = _previous;
                _previous = _current;
                freed.Clear();
                _current = freed;
            }
            _started = true;
            _current[_pendingId] = _pendingKey;
            if (!_pendingAnchor)
            {
                _hasLast = true;
                _lastGroup = _pendingGroup;
                _lastKey = _pendingKey;
            }
            else if (_pendingNewGroup)
            {
                _hasLast = true;
                _lastGroup = _pendingGroup;
                _lastKey = _pendingId;
            }
        }

        /// <summary>The writer queued the deletion of a group's lines.</summary>
        public void GroupDeleted(long group) => _deleted.Add(group);

        /// <summary>A rollback: everything is forgotten, as in a new writer.</summary>
        public void Reset()
        {
            _hasLast = false;
            _lastGroup = 0;
            _lastKey = 0;
            _current.Clear();
            _previous.Clear();
            _started = false;
            _deleted.Clear();
        }

        /// <summary>A heading line: the text starts with the two chars <c>&lt;h</c> (ordinal,
        /// case-sensitive, no trimming).</summary>
        public static bool IsHeading(string? text) =>
            text != null && text.Length >= 2 && text[0] == '<' && text[1] == 'h';
    }
}
