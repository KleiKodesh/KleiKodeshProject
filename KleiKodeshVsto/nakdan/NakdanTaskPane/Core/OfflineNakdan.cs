using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;

namespace NakdanTaskPane.Core
{
    /// <summary>
    /// Offline nikud (the Nakdimon model), done outside Word by the Kitvei Hakodesh service. The
    /// add-in plugs the service client in at startup of the pane; without Kitvei Hakodesh installed
    /// (or in the debugger app) there is no provider and the pane offers online nikud only.
    /// </summary>
    public interface IOfflineNakdan
    {
        /// <summary>The text (undotted) with nikud after each Hebrew letter.</summary>
        Task<string> VowelizeAsync(string text, CancellationToken cancellationToken);

        /// <summary>Vowelings of the word of <paramref name="length"/> characters at <paramref name="offset"/> in <paramref name="context"/>, most likely first; each takes the place of exactly those characters.</summary>
        Task<List<string>> WordOptionsAsync(string context, int offset, int length, CancellationToken cancellationToken);

        /// <summary>Starts the service and loads the model in the background, so the first request is quick. Never throws.</summary>
        Task WarmUpAsync(CancellationToken cancellationToken);
    }

    public static class OfflineNakdan
    {
        /// <summary>Set by the add-in when the Kitvei Hakodesh service is installed.</summary>
        public static IOfflineNakdan Provider { get; set; }

        public static bool IsAvailable => Provider != null;
    }
}
