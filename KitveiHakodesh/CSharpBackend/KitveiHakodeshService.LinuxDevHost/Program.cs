using KitveiHakodeshService.Biographies;
using KitveiHakodeshService.Catalog;
using KitveiHakodeshService.Dictionary;
using KitveiHakodeshService.HebrewBooks;
using KitveiHakodeshService.Http;
using KitveiHakodeshService.Ipc;
using KitveiHakodeshService.KitveiHakodesh;
using KitveiHakodeshService.LocalFiles;
using KitveiHakodeshService.Pdf;
using KitveiHakodeshService.SemanticSearch;
using KitveiHakodeshService.SeforimDb;
using KitveiHakodeshService.UserSettings;
using KitveiHakodesh.Core.FastDocView;
using KitveiHakodesh.Core.UserSpace;
using KitveiHakodesh.Core.WebsiteIcons;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

// The service's Dispatcher behind its HTTP door, for run-linux-rig.mjs (see the csproj). What the service's Program.BuildDataHost starts beside
// them is left out: the pipe (Windows' access lists), the indexers, the library download and the updater, which no scenario of the editor uses.
// What Dispatcher is made of is asked for at once below: a service added there and not here ends the start with its name.

// All data goes where the rig says, never beside the build or in the user's folders.
foreach (string needed in new[] { "KHS_DATA_DIR", "KHS_APP_ROOT" })
    if (string.IsNullOrEmpty(Environment.GetEnvironmentVariable(needed)))
    {
        Console.Error.WriteLine(needed + " is not set: run e2e-hosted/run-linux-rig.mjs.");
        return 2;
    }

var builder = Host.CreateApplicationBuilder(args);
var services = builder.Services;
services.AddSingleton(_ => new HttpClient());
services.AddSingleton<LocalFileIndexService>();
services.AddSingleton<HebrewBooksService>();
services.AddSingleton<DictionaryService>();
services.AddSingleton<BiographiesService>();
services.AddSingleton<SeforimDbService>();
services.AddSingleton<SearchExpansionService>();
services.AddSingleton<FullTextSearchService>();
services.AddSingleton<CatalogTocSearchService>();
services.AddSingleton<UserSettingsService>();
services.AddSingleton<HttpHostState>();
services.AddSingleton<LocalFileGrants>();
services.AddSingleton(provider =>
{
    ILogger logger = provider.GetRequiredService<ILoggerFactory>().CreateLogger("FastDocView");
    return new FastDocViewOpenDocuments((message, exception) => logger.LogError(exception, "{Message}", message));
});
services.AddSingleton(_ => new WebsiteIconCache());
services.AddSingleton<UserSpaceFolderIndexes>();
services.AddSingleton<WordConversionService>();
services.AddSingleton<OwnerRegistry>();
services.AddSingleton<IdleMemoryTrimmer>();
services.AddSingleton<SemanticSearchService>();
services.AddSingleton<SeforimLibraryDownloadService>();
services.AddSingleton<Updater>();
services.AddSingleton<Dispatcher>();
services.AddHostedService<HttpHostServer>();
services.AddHostedService<OwnerWatcher>();      // ends with the rig that started it (KHS_OWNER_PID)

using IHost host = builder.Build();
host.Services.GetRequiredService<Dispatcher>();
await host.StartAsync();
var state = host.Services.GetRequiredService<HttpHostState>();
// the service itself tells its port and token over the pipe alone; here the one reader is the rig that started this process
Console.WriteLine($"LINUX-DEV-HOST {await state.GetPortAsync(CancellationToken.None)} {state.Token}");
await host.WaitForShutdownAsync();
return 0;
