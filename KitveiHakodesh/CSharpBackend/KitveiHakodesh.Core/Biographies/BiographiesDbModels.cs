using System.Collections.Generic;
using MessagePack;

namespace KitveiHakodesh.Core.Biographies
{
    /// <summary>What the biographies widget needs once: eras, sources and the license texts.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class BiographiesInfo
    {
        /// <summary>False when Biographies.db is not installed; everything else is then empty.</summary>
        public bool Available { get; set; }

        /// <summary>The credit the license requires to be visible ("הביוגרפיות נערכו ע"י abaye").</summary>
        public string Attribution { get; set; } = "";
        public string License { get; set; } = "";
        /// <summary>The NOTICE text of the data (AGPL-3.0 plus the attribution term).</summary>
        public string Notice { get; set; } = "";
        public string? Release { get; set; }
        public string? Built { get; set; }
        public int TotalCount { get; set; }
        /// <summary>Eras that have entries, in chronological order.</summary>
        public List<BiographyEra> Eras { get; set; } = new List<BiographyEra>();
        public List<BiographyCredit> Credits { get; set; } = new List<BiographyCredit>();
    }

    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class BiographyEra
    {
        public int Id { get; set; }
        public string Label { get; set; } = "";
        public int Count { get; set; }
    }

    /// <summary>A source the entries were written from, and how it must be credited.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class BiographyCredit
    {
        public string Name { get; set; } = "";
        public string? Author { get; set; }
        public string? AuthorSite { get; set; }
        public string? Publisher { get; set; }
        public string? Site { get; set; }
        public string? License { get; set; }
        public string? LicenseUrl { get; set; }
        public string? Attribution { get; set; }
        /// <summary>True when the attribution must be shown.</summary>
        public bool Required { get; set; }
    }

    /// <summary>Birth or death: Hebrew date, Gregorian year and place, each optional.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class BiographyLifeEvent
    {
        public string? Hebrew { get; set; }
        public string? Gregorian { get; set; }
        public string? Place { get; set; }
    }

    /// <summary>What a card shows before it is opened.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class BiographyCard
    {
        public int Id { get; set; }
        public string Name { get; set; } = "";
        public string? Honorific { get; set; }
        public string Era { get; set; } = "";
        public string? Generation { get; set; }
        public List<string> KnownAs { get; set; } = new List<string>();
        public BiographyLifeEvent? Born { get; set; }
        public BiographyLifeEvent? Died { get; set; }
        public string? Summary { get; set; }
    }

    /// <summary>A teacher, student or relative; <see cref="Ref"/> is their own entry's id.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class BiographyPerson
    {
        public string Name { get; set; } = "";
        public string? Relation { get; set; }
        public int? Ref { get; set; }
    }

    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class BiographyWork
    {
        public string Title { get; set; } = "";
        public string? Description { get; set; }
    }

    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class BiographySource
    {
        /// <summary>The credit's display name (<see cref="BiographyCredit.Name"/>).</summary>
        public string Credit { get; set; } = "";
        public string? Title { get; set; }
        public string Url { get; set; } = "";
    }

    /// <summary>The rest of a card, read when it is opened.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class BiographyDetails
    {
        public int Id { get; set; }
        public List<string> Region { get; set; } = new List<string>();
        public string? Buried { get; set; }
        public List<string> Roles { get; set; } = new List<string>();
        public string? MentionedIn { get; set; }
        public List<BiographyPerson> Teachers { get; set; } = new List<BiographyPerson>();
        public List<BiographyPerson> Students { get; set; } = new List<BiographyPerson>();
        public List<BiographyPerson> Family { get; set; } = new List<BiographyPerson>();
        public List<BiographyWork> Works { get; set; } = new List<BiographyWork>();
        public string? Remember { get; set; }
        public List<BiographySource> Sources { get; set; } = new List<BiographySource>();
    }
}
