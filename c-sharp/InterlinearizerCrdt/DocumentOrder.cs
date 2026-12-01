using System.Collections.Frozen;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Interlinearizer.Crdt;

/// <summary>
/// Orders token refs by where they sit in the text, as the TypeScript <c>compareDocumentOrder</c>
/// orders them with no heading placements. Books come in canonical order, then chapters, verses
/// and offsets. A heading's tokens follow all of its verse's text.
///
/// Refs left tied, such as those at one offset of verses <c>1a</c> and <c>1b</c>, are ordered
/// ordinally by ref.
///
/// Each ref must be one that a tokenized book produces. Any other ref may throw, as one whose
/// book code is outside the canon does.
/// </summary>
public static partial class DocumentOrder
{
    /// <summary>The fewest refs <see cref="FirstVerses"/> lists, unless it is given fewer.</summary>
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

    /// <summary>A token ref's position in the text.</summary>
    private readonly record struct Place(string TokenRef, int Book, int Chapter, int Verse, bool InHeading, int CharStart)
        : IComparable<Place>
    {
        public static Place Of(string tokenRef)
        {
            var parts = tokenRef[(tokenRef.IndexOf(' ') + 1)..].Replace(RightToLeftMark, "").Split(':');
            return new Place(
                tokenRef,
                BookNumbers[Entities.Refs.BookOf(tokenRef)],
                int.Parse(parts[0]),
                int.Parse(LeadingDigits().Match(parts[1]).Value),
                parts[1].Contains('/'),
                int.Parse(parts[2]));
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

    /// <summary>A mark that a sid may carry beside its chapter or verse number, as the scripture library accepts.</summary>
    private const string RightToLeftMark = "\u200F";

    [GeneratedRegex("^[0-9]+")]
    private static partial Regex LeadingDigits();

    /// <summary>Each book code's number in the canon of <c>@sillsdev/scripture</c>, from 1.</summary>
    private static readonly FrozenDictionary<string, int> BookNumbers = LoadBookNumbers();

    private static FrozenDictionary<string, int> LoadBookNumbers()
    {
        using var stream = typeof(DocumentOrder).Assembly.GetManifestResourceStream("canon-book-ids.json")
            ?? throw new InvalidOperationException("The canon's book codes are not embedded in the assembly.");
        var codes = JsonSerializer.Deserialize<string[]>(stream)!;
        return codes.Select((code, index) => (code, index)).ToFrozenDictionary(p => p.code, p => p.index + 1, StringComparer.OrdinalIgnoreCase);
    }
}
