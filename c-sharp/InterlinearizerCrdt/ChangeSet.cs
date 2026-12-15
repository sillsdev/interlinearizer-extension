using System.Text.Json.Serialization;
using Interlinearizer.Crdt.Entities;

namespace Interlinearizer.Crdt;

/// <summary>A record as a command read it and as its edit leaves it, under one id.</summary>
public record RecordUpdate<T>(T Before, T After);

/// <summary>
/// Creates, updates and deletes of one record kind. An update writes only the fields that differ
/// between its before and its after, key by key for a multistring or feature map. A field that
/// the update leaves alone keeps any value that another commit wrote after the read.
/// </summary>
/// <param name="Creates">Records to store under ids that no stored record has.</param>
/// <param name="Updates">Edits to stored records; an edit of a record not stored is skipped.</param>
/// <param name="Deletes">
/// Records to remove, as read, of which only the id arrives. A record not stored is skipped.
/// </param>
public record RecordChanges<T>(IReadOnlyList<T> Creates, IReadOnlyList<RecordUpdate<T>> Updates, IReadOnlyList<DeletedRecord> Deletes)
{
    public static RecordChanges<T> Create(params T[] records) => new(records, [], []);
    public static RecordChanges<T> Update(params RecordUpdate<T>[] updates) => new([], updates, []);
    public static RecordChanges<T> Delete(params Guid[] ids) => new([], [], ids.Select(id => new DeletedRecord(id)).ToList());
}

/// <summary>The id of a record that a change set deletes; the rest of the record is ignored.</summary>
public record DeletedRecord(Guid Id);

/// <summary>
/// One command's changes, applied all-or-nothing. A record kind it leaves alone is absent. An id
/// appears at most once in every kind's creates, updates and deletes together, because Harmony
/// keeps every entity in one table.
/// </summary>
public record ChangeSet
{
    /// <summary>Names the command that made the changes.</summary>
    public required string Intent { get; init; }

    /// <summary>
    /// An edit of the project's own fields; absent when the changes leave them alone. Like a
    /// record's update, it writes only the fields that differ.
    /// </summary>
    public RecordUpdate<ProjectScope>? Scope { get; init; }

    public RecordChanges<SegmentAnalysis>? SegmentAnalyses { get; init; }
    public RecordChanges<SegmentAnalysisLink>? SegmentAnalysisLinks { get; init; }
    public RecordChanges<TokenAnalysis>? TokenAnalyses { get; init; }
    public RecordChanges<TokenAnalysisLink>? TokenAnalysisLinks { get; init; }
    public RecordChanges<PhraseAnalysis>? PhraseAnalyses { get; init; }
    public RecordChanges<PhraseAnalysisLink>? PhraseAnalysisLinks { get; init; }
}

/// <summary>What an apply changed in one record kind.</summary>
/// <param name="Puts">Each record created or changed, as stored.</param>
/// <param name="Deletes">The id of each record deleted.</param>
public record AppliedRecords<T>(IReadOnlyList<T> Puts, IReadOnlyList<Guid> Deletes)
{
    /// <summary>The records that <see cref="Deletes"/> names, as stored before the apply; null when there are none.</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public IReadOnlyList<T>? Removed { get; init; }

    /// <summary>
    /// The links among <see cref="Deletes"/> that a deleted analysis took with it, as stored before
    /// the apply; null when there are none.
    /// </summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public IReadOnlyList<T>? Taken { get; init; }
}

/// <summary>
/// What an apply changed, by record kind. A kind it left alone is absent, and left off the wire, as
/// the TypeScript seam expects.
/// </summary>
public record AppliedChangeSet
{
    /// <summary>The intent of the changes applied.</summary>
    public required string Intent { get; init; }

    /// <summary>The project's own fields as stored; absent when the changes carry no scope update.</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public ProjectScope? Scope { get; init; }

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public AppliedRecords<SegmentAnalysis>? SegmentAnalyses { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public AppliedRecords<SegmentAnalysisLink>? SegmentAnalysisLinks { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public AppliedRecords<TokenAnalysis>? TokenAnalyses { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public AppliedRecords<TokenAnalysisLink>? TokenAnalysisLinks { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public AppliedRecords<PhraseAnalysis>? PhraseAnalyses { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public AppliedRecords<PhraseAnalysisLink>? PhraseAnalysisLinks { get; init; }
}

/// <summary>The fields of a project that a session edits beside its analysis.</summary>
public record ProjectScope(List<string> AnalysisLanguages, string? TargetProjectId, string? Description, SegmentationDelta? Segmentation)
{
    /// <summary>The fields of <paramref name="project"/>, as a copy that shares nothing with it.</summary>
    public static ProjectScope Of(InterlinearProject project) =>
        new(project.AnalysisLanguages.ToList(), project.TargetProjectId, project.Description, project.Segmentation?.Copy());
}

/// <summary>A summary of a project's analysis, read without returning its records.</summary>
/// <param name="Empty">Whether the project stores no records and moves no boundaries.</param>
/// <param name="HasFreeTranslations">Whether any segment analysis has a free translation that is not blank.</param>
public record ProjectState(bool Empty, bool HasFreeTranslations);

/// <summary>A project's own fields and every record it stores, read together.</summary>
public record ProjectExport(ProjectScope Scope, TextAnalysis Analysis);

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

/// <summary>Payloads of every kind, one list per kind, each in no set order.</summary>
public record AnalysisPayloads(
    List<TokenAnalysis> TokenAnalyses,
    List<PhraseAnalysis> PhraseAnalyses,
    List<SegmentAnalysis> SegmentAnalyses);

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
