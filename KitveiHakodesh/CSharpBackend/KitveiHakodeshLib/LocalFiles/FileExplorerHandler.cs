using System;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using KitveiHakodesh.Core.LocalFiles.Explorer;
using KitveiHakodeshLib.Bridge;

namespace KitveiHakodeshLib.LocalFile
{
    /// <summary>
    /// The file explorer page's questions (Core ExplorerOperations). Answered in this process, not by the service: the installed service
    /// is Windows' system account, without the user's mapped drives, access rights and quick access.
    /// </summary>
    public sealed class FileExplorerHandler
    {
        private readonly WebBridge _bridge;
        public FileExplorerHandler(WebBridge bridge) => _bridge = bridge;

        /// <summary>True when the action was one of the page's.</summary>
        public bool TryHandle(string action, JsonElement root, string id)
        {
            switch (action)
            {
                case "explorerList": Answer(id, async () => Shape(await ExplorerOperations.List(Text(root, "path")).ConfigureAwait(false))); return true;
                case "explorerPlaces":
                    Answer(id, async () => new { places = (await ExplorerOperations.ListPlaces().ConfigureAwait(false)).Select(p => new { path = p.Path, name = p.Name, kind = p.Kind }) });
                    return true;
                case "explorerNearest": Answer(id, async () => new { path = await ExplorerOperations.Nearest(Text(root, "path")).ConfigureAwait(false) }); return true;
                case "explorerIcon":
                    string path = Text(root, "path");
                    bool isFolder = root.TryGetProperty("isFolder", out var folder) && folder.ValueKind == JsonValueKind.True;
                    int pixels = root.TryGetProperty("pixels", out var size) && size.TryGetInt32(out int asked) ? asked : 16;
                    Answer(id, async () => { var icon = await ExplorerOperations.Icon(path, isFolder, pixels).ConfigureAwait(false); return new { key = icon.Key, png = icon.Png }; });
                    return true;
                case "explorerDo":
                    var request = new ExplorerAction
                    {
                        Kind = Text(root, "kind"), Folder = Text(root, "folder"), Text = Text(root, "text"), MenuId = Number(root, "menuId"), Id = Number(root, "id"),
                        Flag = root.TryGetProperty("flag", out var flag) && flag.ValueKind == JsonValueKind.True,
                        Paths = root.TryGetProperty("paths", out var paths) && paths.ValueKind == JsonValueKind.Array ? paths.EnumerateArray().Select(p => p.GetString()).ToList() : new System.Collections.Generic.List<string>(),
                    };
                    Answer(id, async () =>
                    {
                        var answer = await ExplorerActions.Do(request).ConfigureAwait(false);
                        return new
                        {
                            ok = answer.Ok, text = answer.Text, menuId = answer.MenuId, version = answer.Version, isWhole = answer.IsWhole,
                            names = answer.Names.Select(n => new { name = n.Name, isOther = n.IsOther, cameOrWent = n.CameOrWent, entry = n.Entry == null ? null : Shape(n.Entry) }),
                            items = answer.Items.Select(i => new { id = i.Id, label = i.Label, verb = i.Verb, iconPng = i.IconPng, separator = i.Separator, disabled = i.Disabled, @checked = i.Checked, isDefault = i.IsDefault, hasSubmenu = i.HasSubmenu, submenuKey = i.SubmenuKey }),
                        };
                    });
                    return true;
                default: return false;
            }
        }

        private static string Text(JsonElement root, string name) => root.TryGetProperty(name, out var value) ? value.GetString() ?? "" : "";

        private static int Number(JsonElement root, string name) => root.TryGetProperty(name, out var value) && value.TryGetInt32(out int number) ? number : 0;

        private static object Shape(ExplorerEntry e) => new { name = e.Name, isFolder = e.IsFolder, size = e.Size, modifiedMs = e.ModifiedMs, typeName = e.TypeName };

        private static object Shape(ExplorerListing listing) => new
        {
            entries = listing.Entries.Select(Shape),
            otherFiles = listing.OtherFiles,
            error = listing.Error,
        };

        private async void Answer(string id, Func<Task<object>> work)
        {
            try { _bridge.Reply(id, await work().ConfigureAwait(false)); }
            catch (Exception ex) { _bridge.ReplyError(id, ex); }
        }
    }
}
