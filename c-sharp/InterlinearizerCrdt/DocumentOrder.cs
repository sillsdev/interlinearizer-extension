using System.Collections.Frozen;
using System.Text.RegularExpressions;

namespace Interlinearizer.Crdt;

/// <summary>
/// Orders token refs by where they sit in the text, as the TypeScript <c>compareDocumentOrder</c>
/// orders them with no heading placements. Books come in canonical order, then chapters, verses
/// and offsets. A heading's tokens follow all of its verse's text.
///
/// Refs left tied, such as those at one offset of verses <c>1a</c> and <c>1b</c>, are ordered
/// ordinally by ref.
/// </summary>
public static partial class DocumentOrder
{
    /// <summary>The fewest refs <see cref="FirstVerses"/> lists, unless it is given fewer, as the TypeScript <c>SUMMARY_PLACE_COUNT</c>.</summary>
    public const int SummaryPlaceCount = 12;

    /// <summary>
    /// The refs among <paramref name="tokenRefs"/> in their first verses, in document order: whole
    /// verses, as few as hold <see cref="SummaryPlaceCount"/> refs, or all of them when fewer do.
    /// </summary>
    public static List<string> FirstVerses(IEnumerable<string> tokenRefs)
    {
        var places = tokenRefs.Select(Place.Of).Order().ToList();
        var end = Math.Min(SummaryPlaceCount, places.Count);
        while (end < places.Count && places[end - 1].SameVerse(places[end])) end++;
        return places.Take(end).Select(p => p.TokenRef).ToList();
    }

    /// <summary>A token ref's position, parsed as the TypeScript <c>parseUsage</c> parses it.</summary>
    private readonly record struct Place(string TokenRef, int Book, int Chapter, int Verse, bool InHeading, int CharStart)
        : IComparable<Place>
    {
        public static Place Of(string tokenRef)
        {
            var parts = tokenRef[(tokenRef.IndexOf(' ') + 1)..].Split(':');
            var versePart = parts.ElementAtOrDefault(1) ?? "";
            var verse = LeadingDigits().Match(versePart);
            return new Place(
                tokenRef,
                BookNumbers.GetValueOrDefault(Entities.Refs.BookOf(tokenRef)),
                int.TryParse(parts[0], out var chapter) ? chapter : 0,
                verse.Success ? int.Parse(verse.Value) : 0,
                versePart.Contains('/'),
                int.TryParse(parts.ElementAtOrDefault(2), out var charStart) ? charStart : 0);
        }

        public bool SameVerse(Place other) => Book == other.Book && Chapter == other.Chapter && Verse == other.Verse;

        public int CompareTo(Place other)
        {
            var order = Book.CompareTo(other.Book);
            if (order == 0) order = Chapter.CompareTo(other.Chapter);
            if (order == 0) order = Verse.CompareTo(other.Verse);
            if (order == 0) order = InHeading.CompareTo(other.InHeading);
            if (order == 0) order = CharStart.CompareTo(other.CharStart);
            return order != 0 ? order : string.CompareOrdinal(TokenRef, other.TokenRef);
        }
    }

    [GeneratedRegex("^[0-9]+")]
    private static partial Regex LeadingDigits();

    /// <summary>Each book code's number in the canon of <c>@sillsdev/scripture</c>, from 1; a code outside it has none.</summary>
    private static readonly FrozenDictionary<string, int> BookNumbers = new[]
    {
        "GEN", "EXO", "LEV", "NUM", "DEU", "JOS", "JDG", "RUT", "1SA", "2SA", "1KI", "2KI", "1CH", "2CH", "EZR", "NEH",
        "EST", "JOB", "PSA", "PRO", "ECC", "SNG", "ISA", "JER", "LAM", "EZK", "DAN", "HOS", "JOL", "AMO", "OBA", "JON",
        "MIC", "NAM", "HAB", "ZEP", "HAG", "ZEC", "MAL", "MAT", "MRK", "LUK", "JHN", "ACT", "ROM", "1CO", "2CO", "GAL",
        "EPH", "PHP", "COL", "1TH", "2TH", "1TI", "2TI", "TIT", "PHM", "HEB", "JAS", "1PE", "2PE", "1JN", "2JN", "3JN",
        "JUD", "REV", "TOB", "JDT", "ESG", "WIS", "SIR", "BAR", "LJE", "S3Y", "SUS", "BEL", "1MA", "2MA", "3MA", "4MA",
        "1ES", "2ES", "MAN", "PS2", "ODA", "PSS", "JSA", "JDB", "TBS", "SST", "DNT", "BLT", "XXA", "XXB", "XXC", "XXD",
        "XXE", "XXF", "XXG", "FRT", "BAK", "OTH", "3ES", "EZA", "5EZ", "6EZ", "INT", "CNC", "GLO", "TDX", "NDX", "DAG",
        "PS3", "2BA", "LBA", "JUB", "ENO", "1MQ", "2MQ", "3MQ", "REP", "4BA", "LAO",
    }.Select((code, index) => (code, index)).ToFrozenDictionary(p => p.code, p => p.index + 1, StringComparer.OrdinalIgnoreCase);
}
