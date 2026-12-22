using System;
using System.Collections.Generic;
using System.Text;
using System.Text.RegularExpressions;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>The categories of ONE library file as read from it: local ids, plain data.</summary>
    internal sealed class SeforimDbCategorySource
    {
        public SeforimDbCategorySource(int slot) { Slot = slot; }

        /// <summary>0 = the primary library, N = the additional library in slot N.</summary>
        public int Slot { get; }

        /// <summary>(id, parentId, title) in sibling order.</summary>
        public List<(int Id, int? ParentId, string Title)> Categories { get; } = new();

        /// <summary>Category id to the number of books filed directly in it.</summary>
        public Dictionary<int, int> DirectBookCounts { get; } = new();
    }

    /// <summary>
    /// The catalog folders of the primary library and every additional library as ONE tree. A folder
    /// of an additional library joins the primary (or an earlier library's) folder that has the SAME
    /// FULL PATH from the top, so there is one "תנ"ך" shelf holding the books of every library; the
    /// folders with no counterpart stay as folders of their own, under the merged parent.
    ///
    /// Otzaria's generated library wraps everything in one top-level "ספרים אישיים" folder, with the
    /// user's own folders in it ("ספרים אישיים / My folder / הלכה"). A folder directly in the wrapper,
    /// or directly in such an own folder, joins the top-level folder of its name when there is one, and
    /// what is under it follows. The rest stays in the wrapper; a wrapper left empty is not shown.
    ///
    /// THINKING only (Core/CLAUDE.md 5a): it is given plain rows and holds no connection. A few
    /// hundred folders, built once per set of library files and cached by the caller.
    ///
    /// Global folder ids: a primary folder keeps its id; a folder of library slot N that stays its own
    /// gets <see cref="SeforimDbLibraryId.ToGlobalSmall"/>. A folder holding books of several
    /// libraries lists each as a (slot, local category id) source.
    /// </summary>
    internal sealed class SeforimDbCategoryGraph
    {
        private const char PathSeparator = '\u001F';

        /// <summary>The top-level folder Otzaria puts around the library it generates from the user's own books.</summary>
        private const string PersonalBooksKey = "ספרים אישיים";

        /// <summary>Whether a top-level folder title is the personal-books wrapper.</summary>
        internal static bool IsPersonalBooksRoot(string title) => TitleKey(title) == PersonalBooksKey;

        private sealed class Folder
        {
            public int GlobalId;
            /// <summary>The slot of the library that first created the folder; only a LATER library joins it.</summary>
            public int FirstSlot;
            public string Title = "";
            public string PathKey = "";
            public int? ParentGlobalId;
            public readonly List<(int Slot, int LocalId)> Sources = new();
            public readonly List<Folder> Children = new();
            public int DirectBookCount;
            public int SubtreeBookCount = -1;
        }

        private readonly Dictionary<int, Folder> _byGlobalId = new();
        private readonly List<Folder> _roots = new();

        private SeforimDbCategoryGraph() { }

        private readonly Dictionary<(int Slot, int LocalId), Folder> _bySource = new();

        /// <summary>The catalog path of a library's category, root first, in the MERGED tree (so a folder
        /// that joined a primary folder shows the primary's whole path). Null for an unknown category.</summary>
        public List<string>? PathTitles(int slot, int localCategoryId)
        {
            if (!_bySource.TryGetValue((slot, localCategoryId), out var folder)) return null;
            return ChainOf(folder.GlobalId)?.ConvertAll(step => step.Title);
        }

        /// <summary>The merged-tree folder (global id) a library's category shows in; null for an unknown category.</summary>
        public int? FolderIdOf(int slot, int localCategoryId) =>
            _bySource.TryGetValue((slot, localCategoryId), out var folder) ? folder.GlobalId : null;

        /// <summary>The ids (global, root first) of the merged-tree chain of a library's category - the
        /// folder it joined and every folder above it. Null for an unknown category.</summary>
        public List<int>? ChainIds(int slot, int localCategoryId)
        {
            if (!_bySource.TryGetValue((slot, localCategoryId), out var folder)) return null;
            return ChainOf(folder.GlobalId)?.ConvertAll(step => step.Id);
        }

        /// <summary>The slots of libraries left out because a category id does not fit their id band.</summary>
        public List<int> SkippedSlots { get; } = new();

        /// <summary>The folder's ancestors and itself, root first (id, title); null for an unknown folder id.</summary>
        public List<(int Id, string Title)>? ChainOf(int globalId)
        {
            if (!_byGlobalId.TryGetValue(globalId, out var folder)) return null;
            var chain = new List<(int, string)>();
            var seen = new HashSet<int>();
            for (Folder? f = folder; f != null && seen.Add(f.GlobalId); )
            {
                chain.Add((f.GlobalId, f.Title));
                f = f.ParentGlobalId is int parent && _byGlobalId.TryGetValue(parent, out var up) ? up : null;
            }
            chain.Reverse();
            return chain;
        }

        /// <summary>Builds the merged tree. <paramref name="sources"/> must list slot 0 first, then
        /// the additional libraries in ascending slot order.</summary>
        public static SeforimDbCategoryGraph Build(IReadOnlyList<SeforimDbCategorySource> sources)
        {
            var graph = new SeforimDbCategoryGraph();
            var byPath = new Dictionary<string, Folder>(StringComparer.Ordinal);
            foreach (var source in sources) graph.AddSource(source, byPath);
            return graph;
        }

        private void AddSource(SeforimDbCategorySource source, Dictionary<string, Folder> byPath)
        {
            // An id the band cannot hold would land in the next library's ids: leave that library out of
            // the tree (it is listed in SkippedSlots) rather than mix its folders with another's.
            if (source.Slot > 0 && source.Categories.Exists(c => c.Id < 0 || c.Id >= SeforimDbLibraryId.SmallIdBand))
            {
                SkippedSlots.Add(source.Slot);
                return;
            }

            var rows = new Dictionary<int, (int? ParentId, string Title)>();
            foreach (var (id, parentId, title) in source.Categories) rows[id] = (parentId, title);

            // Each row resolves to the folder it joins (an existing one with the same full path) or a new
            // folder of its own. Parents resolve first, so the effective path is known top-down.
            var resolved = new Dictionary<int, Folder>();
            var resolving = new HashSet<int>();

            // The personal-books wrapper and the own folders directly in it that match nothing (their
            // children are tried against the top level), and the categories that left the wrapper.
            var wrappers = new HashSet<int>();
            var ownFolders = new HashSet<int>();
            var lifted = new HashSet<int>();

            Folder Resolve(int id)
            {
                if (resolved.TryGetValue(id, out var known)) return known;
                var (parentId, title) = rows[id];
                resolving.Add(id);

                // A parent row that is missing makes a top-level folder, as the catalog does. So does a
                // parent that is still being resolved (a category that is its own ancestor): that row
                // becomes a top-level folder instead of taking the whole catalog down.
                Folder? parent = parentId is int p && rows.ContainsKey(p) && !resolving.Contains(p) ? Resolve(p) : null;
                string key = TitleKey(title);
                string path = parent == null ? key : parent.PathKey + PathSeparator + key;

                Folder? folder = null;
                bool parentLifted = false;
                if (parent == null)
                {
                    if (source.Slot > 0 && key == PersonalBooksKey) wrappers.Add(id);
                }
                else
                {
                    int parentRow = parentId!.Value;
                    parentLifted = lifted.Contains(parentRow);
                    bool inWrapper = wrappers.Contains(parentRow);
                    if ((inWrapper || ownFolders.Contains(parentRow)) && key != PersonalBooksKey)
                    {
                        folder = FindTopLevel(key, byPath, source.Slot);
                        if (folder == null && inWrapper) ownFolders.Add(id);
                    }
                    if (folder != null || parentLifted) lifted.Add(id);
                }

                if (folder == null)
                {
                    // Two own folders can bring the same new subfolder to one main folder: lifted rows also
                    // join a folder of their own library.
                    if (byPath.TryGetValue(path, out var sameFolder) && (sameFolder.FirstSlot < source.Slot || parentLifted)) folder = sameFolder;
                    else if (parent == null) folder = FindUnderSplitRoot(key, byPath, source.Slot);
                }

                if (folder == null)
                {
                    folder = new Folder
                    {
                        GlobalId = SeforimDbLibraryId.ToGlobalSmall(source.Slot, id),
                        FirstSlot = source.Slot,
                        Title = title,
                        PathKey = path,
                        ParentGlobalId = parent?.GlobalId,
                    };
                    _byGlobalId[folder.GlobalId] = folder;
                    (parent == null ? _roots : parent.Children).Add(folder);
                    byPath[path] = folder;
                }
                else if (parent == null && folder.PathKey != path) byPath[path] = folder; // the split-root alias

                folder.Sources.Add((source.Slot, id));
                _bySource[(source.Slot, id)] = folder;
                if (source.DirectBookCounts.TryGetValue(id, out int count)) folder.DirectBookCount += count;
                resolving.Remove(id);
                resolved[id] = folder;
                return folder;
            }

            // Parents before children, siblings in the source's own order. The rows come in ONE list in sibling
            // order, but a folder is added to its parent's Children the first time it is resolved - and a folder
            // is resolved EARLY when a row under it comes first, so walking the list as it is put a folder
            // ahead of its earlier siblings (the Targumim folder before the Prophets). Walking the tree keeps
            // each folder's children in the source's order.
            var childrenOf = new Dictionary<int, List<int>>();
            var roots = new List<int>();
            foreach (var (id, parentId, _) in source.Categories)
            {
                if (parentId is int parent && rows.ContainsKey(parent)) (childrenOf.TryGetValue(parent, out var list) ? list : childrenOf[parent] = new List<int>()).Add(id);
                else roots.Add(id);
            }
            var walk = new Stack<int>();
            for (int i = roots.Count - 1; i >= 0; i--) walk.Push(roots[i]);
            while (walk.Count > 0)
            {
                int id = walk.Pop();
                Resolve(id);
                if (childrenOf.TryGetValue(id, out var kids))
                    for (int i = kids.Count - 1; i >= 0; i--) walk.Push(kids[i]);
            }
            // Anything the walk did not reach (a category that is its own ancestor).
            foreach (var (id, _, _) in source.Categories) Resolve(id);

            // What the wrapper held moved out: drop the folders left with nothing in them, inner ones first.
            foreach (int id in ownFolders) RemoveIfEmpty(source.Slot, id, byPath);
            foreach (int id in wrappers) RemoveIfEmpty(source.Slot, id, byPath);
        }

        /// <summary>Takes a library's own folder out of the tree when it has no books and no subfolders.</summary>
        private void RemoveIfEmpty(int slot, int localId, Dictionary<string, Folder> byPath)
        {
            var folder = _bySource[(slot, localId)];
            if (folder.FirstSlot != slot || folder.Children.Count > 0 || folder.DirectBookCount > 0) return;
            (folder.ParentGlobalId is int parent ? _byGlobalId[parent].Children : _roots).Remove(folder);
            _byGlobalId.Remove(folder.GlobalId);
            _bySource.Remove((slot, localId));
            if (byPath.TryGetValue(folder.PathKey, out var named) && named == folder) byPath.Remove(folder.PathKey);
        }

        /// <summary>The top-level folder of an earlier library with this name, or the one it splits into; null when none.</summary>
        private Folder? FindTopLevel(string key, Dictionary<string, Folder> byPath, int slot) =>
            byPath.TryGetValue(key, out var hit) && hit.FirstSlot < slot ? hit : FindUnderSplitRoot(key, byPath, slot);

        /// <summary>
        /// A top-level folder of an additional library named "X Y", when no top-level folder has that
        /// name: it joins the folder Y inside the top-level folder X. Otzaria-shaped libraries keep
        /// "תלמוד בבלי" at the top; the official library nests it as "תלמוד" then "בבלי".
        /// </summary>
        private Folder? FindUnderSplitRoot(string key, Dictionary<string, Folder> byPath, int slot)
        {
            foreach (var root in _roots)
            {
                if (root.FirstSlot >= slot) continue;
                string head = root.PathKey;
                if (!key.StartsWith(head + " ", StringComparison.Ordinal)) continue;
                if (byPath.TryGetValue(head + PathSeparator + key.Substring(head.Length + 1), out var hit) && hit.FirstSlot < slot)
                    return hit;
            }
            return null;
        }

        /// <summary>A title as a comparison key: quote and gershayim variants dropped, spaces collapsed.</summary>
        private static string TitleKey(string title) =>
            Spaces.Replace(Quotes.Replace(title, ""), " ").Trim();

        private static readonly Regex Quotes = new("[\"'`׳״‘’“”]", RegexOptions.CultureInvariant);
        private static readonly Regex Spaces = new(@"\s+", RegexOptions.CultureInvariant);

        // ── Reading ──────────────────────────────────────────────────────────────────

        /// <summary>The direct subfolders of a folder (null = the top level), in order: the primary
        /// library's first, then the additional libraries' own folders. Null for an unknown folder id.</summary>
        public List<(int Id, string Title, int BookCount, bool HasSubfolders)>? ChildFolders(int? globalId)
        {
            List<Folder> children;
            if (globalId == null) children = _roots;
            else if (_byGlobalId.TryGetValue(globalId.Value, out var folder)) children = folder.Children;
            else return null;

            var list = new List<(int, string, int, bool)>(children.Count);
            foreach (var child in children) list.Add((child.GlobalId, child.Title, Subtree(child), child.Children.Count > 0));
            return list;
        }

        /// <summary>The (slot, local category id) pairs whose directly filed books show in the folder.</summary>
        public IReadOnlyList<(int Slot, int LocalId)>? SourcesOf(int globalId) =>
            _byGlobalId.TryGetValue(globalId, out var folder) ? folder.Sources : null;

        private static int Subtree(Folder folder)
        {
            if (folder.SubtreeBookCount >= 0) return folder.SubtreeBookCount;
            int total = folder.DirectBookCount;
            foreach (var child in folder.Children) total += Subtree(child);
            folder.SubtreeBookCount = total;
            return total;
        }
    }
}
