using System.Text.Json.Serialization;
using Interlinearizer.Crdt.Entities;

namespace Interlinearizer.Crdt;

/// <summary>Whole-record puts and deletes of one record kind.</summary>
/// <param name="Puts">Records as wanted whole; <see cref="PutMode"/> decides how a stored one is written.</param>
/// <param name="Deletes">Ids of records to remove; an id with nothing stored under it is skipped.</param>
public record RecordChanges<T>(IReadOnlyList<T> Puts, IReadOnlyList<Guid> Deletes)
{
    public static RecordChanges<T> Put(params T[] records) => new(records, []);
    public static RecordChanges<T> Delete(params Guid[] ids) => new([], ids);
}

/// <summary>
/// One command's changes, applied all-or-nothing. A record kind it leaves alone is absent, and an
/// id appears at most once in every kind's puts and deletes together, since Harmony keeps every
/// entity in one table. A kind absent here is absent on the wire.
/// </summary>
public record ChangeSet
{
    /// <summary>Names the command that made the changes.</summary>
    public required string Intent { get; init; }

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public RecordChanges<SegmentAnalysis>? SegmentAnalyses { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public RecordChanges<SegmentAnalysisLink>? SegmentAnalysisLinks { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public RecordChanges<TokenAnalysis>? TokenAnalyses { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public RecordChanges<TokenAnalysisLink>? TokenAnalysisLinks { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public RecordChanges<PhraseAnalysis>? PhraseAnalyses { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public RecordChanges<PhraseAnalysisLink>? PhraseAnalysisLinks { get; init; }
}

/// <summary>How an apply writes a put whose record is already stored.</summary>
public enum PutMode
{
    /// <summary>Replace the stored record whole, dropping any field the put lacks.</summary>
    Replace,
    /// <summary>
    /// Write only what differs between the stored record and the put, key by key for a
    /// multistring or feature map, and nothing when the two agree. The put is still the whole
    /// record wanted: a field or key it lacks is cleared.
    /// </summary>
    Patch,
}

/// <summary>Every stored record, one list per kind, each in no set order.</summary>
public record TextAnalysis(
    List<SegmentAnalysis> SegmentAnalyses,
    List<SegmentAnalysisLink> SegmentAnalysisLinks,
    List<TokenAnalysis> TokenAnalyses,
    List<TokenAnalysisLink> TokenAnalysisLinks,
    List<PhraseAnalysis> PhraseAnalyses,
    List<PhraseAnalysisLink> PhraseAnalysisLinks);

/// <summary>Links of every kind, one list per kind, each in no set order.</summary>
public record AnalysisLinks(
    List<TokenAnalysisLink> TokenAnalysisLinks,
    List<PhraseAnalysisLink> PhraseAnalysisLinks,
    List<SegmentAnalysisLink> SegmentAnalysisLinks);

/// <summary>The links that attach to tokens, each list in no set order.</summary>
public record TokenLinks(List<TokenAnalysisLink> TokenAnalysisLinks, List<PhraseAnalysisLink> PhraseAnalysisLinks);

/// <summary>
/// A token analysis with totals of the token links to it. A token counts once per status, however
/// many links carry it to the analysis. A token approved to two analyses counts toward both.
/// </summary>
/// <param name="ApprovalsByBook">How many tokens hold an approved link to the analysis, by book code, leaving out books with none.</param>
/// <param name="StaleByBook">How many tokens hold a stale link to the analysis, by book code, leaving out books with none.</param>
/// <param name="FirstApprovals">The approving tokens' refs in the first verses holding them, in document order: whole verses, as few as hold the place count that <see cref="AnalysisRepository.SummarizeTokenAnalyses"/> is given, or all of them when fewer do.</param>
/// <param name="FirstStale">As <paramref name="FirstApprovals"/>, for the tokens holding a stale link to the analysis.</param>
public record TokenAnalysisSummary(
    TokenAnalysis Analysis,
    Dictionary<string, int> ApprovalsByBook,
    Dictionary<string, int> StaleByBook,
    List<string> FirstApprovals,
    List<string> FirstStale);

/// <summary>How much analysis text is written in one language.</summary>
/// <param name="Glosses">Word, phrase and morpheme glosses.</param>
/// <param name="FreeTranslations">Segment free translations.</param>
public record LanguageTextCounts(int Glosses, int FreeTranslations);
