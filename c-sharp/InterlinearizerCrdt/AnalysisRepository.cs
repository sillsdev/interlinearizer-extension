using Interlinearizer.Crdt.Changes;
using Microsoft.EntityFrameworkCore;
using Interlinearizer.Crdt.Entities;
using SIL.Harmony;
using SIL.Harmony.Changes;
using SIL.Harmony.Db;

namespace Interlinearizer.Crdt;

/// <summary>
/// Reads and writes the analysis of one <see cref="InterlinearProject"/>, held as Harmony entities
/// in a database shared with the Paratext project's other interlinear projects. Lists of records
/// come back in no promised order, and a lookup by several keys returns each record once. Deleted
/// records, and those of other projects, are not stored for the purposes of these calls.
/// </summary>
public class AnalysisRepository(DataModel dataModel, InterlinearizerCrdtDbContext db, ClientIdentity client, Guid projectId)
{
    /// <summary>The commit metadata key under which an apply records its change set's intent.</summary>
    public const string IntentMetadataKey = "intent";

    /// <summary>
    /// Applies <paramref name="changes"/> as one commit, so whole or not at all. The scope's update
    /// writes only the project fields that differ between its before and its after. A create stores
    /// its record in this project. A create may name a deleted record of its kind in this project; the
    /// create writes the fields that differ from that record, then brings the record back. An update
    /// writes only the fields that differ between its before and its after, key by key for a
    /// multistring or feature map. A field that the update leaves alone keeps any value that another
    /// commit wrote after the read. An update writes nothing when none differs, and skips a record
    /// not stored. The timestamps a record carries are ignored, because the commit stamps them. A
    /// delete of a record not stored, or stored in another project, is skipped. A change set that
    /// changes nothing writes no commit.
    /// </summary>
    /// <returns>
    /// What the commit changed, under the change set's intent: each record that it left stored, as
    /// stored, and the id of each record that it deleted. When the change set carries a scope
    /// update, the reply also holds the project's own fields as stored, even if the update wrote
    /// none. The deleted ids include the links that a deleted analysis took with it. Those links are also reported whole, as stored before the
    /// commit. A skipped update or delete, and an update that wrote nothing, are left out. So is a
    /// delete that a later-dated create undid.
    /// </returns>
    /// <exception cref="ArgumentException">
    /// If any of these holds:
    /// <list type="bullet">
    /// <item>An id appears more than once in the changes, in one record kind or across kinds.</item>
    /// <item>An update's before and after name different ids.</item>
    /// <item>
    /// A create's id is stored, or is or was stored as a record of another kind or in another
    /// project.
    /// </item>
    /// <item>An update's id is stored as another kind or in another project.</item>
    /// <item>A create or update names a project other than this one.</item>
    /// <item>
    /// A create places a link, or an update moves a stored one, onto an analysis stored in another
    /// project, or onto one that will not be stored once the changes apply.
    /// </item>
    /// <item>An update leaves a stored link on an analysis that the changes delete.</item>
    /// </list>
    /// Nothing is applied. Harmony keeps every entity in one table. So two records cannot share an
    /// id across kinds or projects.
    /// </exception>
    public async Task<AppliedChangeSet> Apply(ChangeSet changes)
    {
        var segmentAnalyses = new KindChanges<SegmentAnalysis>("segment analysis", changes.SegmentAnalyses,
            a => new CreateSegmentAnalysisChange(a, projectId),
            PatchSegmentAnalysisChange.Diff,
            id => new DeleteChange<SegmentAnalysis>(id),
            id => new UndeleteChange<SegmentAnalysis>(id));
        var tokenAnalyses = new KindChanges<TokenAnalysis>("token analysis", changes.TokenAnalyses,
            a => new CreateTokenAnalysisChange(a, projectId),
            PatchTokenAnalysisChange.Diff,
            id => new DeleteChange<TokenAnalysis>(id),
            id => new UndeleteChange<TokenAnalysis>(id));
        var phraseAnalyses = new KindChanges<PhraseAnalysis>("phrase analysis", changes.PhraseAnalyses,
            a => new CreatePhraseAnalysisChange(a, projectId),
            PatchPhraseAnalysisChange.Diff,
            id => new DeleteChange<PhraseAnalysis>(id),
            id => new UndeleteChange<PhraseAnalysis>(id));
        var segmentLinks = new KindChanges<SegmentAnalysisLink>("segment analysis link", changes.SegmentAnalysisLinks,
            l => new CreateSegmentAnalysisLinkChange(l, projectId),
            PatchSegmentAnalysisLinkChange.Diff,
            id => new DeleteChange<SegmentAnalysisLink>(id),
            id => new UndeleteChange<SegmentAnalysisLink>(id));
        var tokenLinks = new KindChanges<TokenAnalysisLink>("token analysis link", changes.TokenAnalysisLinks,
            l => new CreateTokenAnalysisLinkChange(l, projectId),
            PatchTokenAnalysisLinkChange.Diff,
            id => new DeleteChange<TokenAnalysisLink>(id),
            id => new UndeleteChange<TokenAnalysisLink>(id));
        var phraseLinks = new KindChanges<PhraseAnalysisLink>("phrase analysis link", changes.PhraseAnalysisLinks,
            l => new CreatePhraseAnalysisLinkChange(l, projectId),
            PatchPhraseAnalysisLinkChange.Diff,
            id => new DeleteChange<PhraseAnalysisLink>(id),
            id => new UndeleteChange<PhraseAnalysisLink>(id));
        var kinds = new IKindChanges[] { segmentAnalyses, tokenAnalyses, phraseAnalyses, segmentLinks, tokenLinks, phraseLinks };
        AssertIdsDistinct(kinds);

        var writtenIds = kinds.SelectMany(k => k.CreateIds.Concat(k.UpdateIds)).ToList();
        var storedKinds = new Dictionary<Guid, string>();
        foreach (var kind in kinds) await kind.LoadStored(this, writtenIds, storedKinds);
        var deleted = await DeletedRecordsUnder(kinds, kinds.SelectMany(k => k.CreateIds).Where(id => !storedKinds.ContainsKey(id)).ToList());
        await AssertLinkedAnalysesStored(kinds);
        var harmonyChanges = new List<IChange>();
        var scopePatch = changes.Scope is { } scope ? PatchInterlinearProjectChange.Diff(projectId, scope.Before, scope.After) : null;
        if (scopePatch is not null) harmonyChanges.Add(scopePatch);
        foreach (var kind in kinds) kind.AddWrites(harmonyChanges, projectId, storedKinds, deleted);
        // Links go before analyses, and every write before any delete, so that a delete cascades
        // only onto the links that the changes leave on the analysis.
        foreach (var kind in kinds.Reverse()) kind.AddDeletes(harmonyChanges, projectId);
        if (harmonyChanges.Count == 0) return new AppliedChangeSet { Intent = changes.Intent, Scope = changes.Scope is null ? null : await ReadScope() };

        var deletedAnalyses = new IKindChanges[] { segmentAnalyses, tokenAnalyses, phraseAnalyses }.SelectMany(k => k.AppliedDeleteIds).ToList();
        if (deletedAnalyses.Count == 0)
        {
            await Commit(harmonyChanges, changes.Intent);
            return await Report(changes.Intent, changes.Scope is not null, segmentAnalyses, tokenAnalyses, phraseAnalyses, segmentLinks, tokenLinks, phraseLinks, [], [], []);
        }

        // A delete takes the links that were on the analysis at its commit's date. When no commit
        // is dated after this one, those are the links on the analysis now. Harmony's clock makes
        // that the usual case.
        await using (var transaction = await db.Database.BeginTransactionAsync())
        {
            var on = await FindLinksToAnalyses(deletedAnalyses);
            var commit = await Commit(harmonyChanges, changes.Intent);
            if (!await db.Commits.WhereAfter(commit).AnyAsync())
            {
                await transaction.CommitAsync();
                return await Report(changes.Intent, changes.Scope is not null, segmentAnalyses, tokenAnalyses, phraseAnalyses, segmentLinks, tokenLinks, phraseLinks,
                    on.SegmentAnalysisLinks, on.TokenAnalysisLinks, on.PhraseAnalysisLinks);
            }
            await transaction.RollbackAsync();
        }
        db.ChangeTracker.Clear();

        // A later-dated commit may have moved a link off the analysis since this commit's date.
        // So every link of the project is a candidate.
        var segmentLinksBefore = await Query<SegmentAnalysisLink>(q => q);
        var tokenLinksBefore = await Query<TokenAnalysisLink>(q => q);
        var phraseLinksBefore = await Query<PhraseAnalysisLink>(q => q);
        await Commit(harmonyChanges, changes.Intent);
        return await Report(changes.Intent, changes.Scope is not null, segmentAnalyses, tokenAnalyses, phraseAnalyses, segmentLinks, tokenLinks, phraseLinks,
            segmentLinksBefore, tokenLinksBefore, phraseLinksBefore);
    }

    private Task<Commit> Commit(List<IChange> harmonyChanges, string intent) =>
        dataModel.AddChanges(client.Id, harmonyChanges, new CommitMetadata { [IntentMetadataKey] = intent });

    /// <summary>
    /// What the commit changed in each kind. Each candidate link that is no longer stored is reported
    /// deleted too, unless the changes deleted it themselves.
    /// </summary>
    private async Task<AppliedChangeSet> Report(string intent, bool scopeCarried,
        KindChanges<SegmentAnalysis> segmentAnalyses, KindChanges<TokenAnalysis> tokenAnalyses, KindChanges<PhraseAnalysis> phraseAnalyses,
        KindChanges<SegmentAnalysisLink> segmentLinks, KindChanges<TokenAnalysisLink> tokenLinks, KindChanges<PhraseAnalysisLink> phraseLinks,
        List<SegmentAnalysisLink> segmentLinkCandidates, List<TokenAnalysisLink> tokenLinkCandidates, List<PhraseAnalysisLink> phraseLinkCandidates) =>
        // Read afresh, not from the commit's snapshots. Harmony keeps no snapshot under a commit
        // dated before others, and the stored records hold the changes of later commits.
        new()
        {
            Intent = intent,
            Scope = scopeCarried ? await ReadScope() : null,
            SegmentAnalyses = await segmentAnalyses.Applied(this, []),
            SegmentAnalysisLinks = await segmentLinks.Applied(this, await Taken<SegmentAnalysisLink>(segmentLinkCandidates, segmentLinks.AppliedDeleteIds)),
            TokenAnalyses = await tokenAnalyses.Applied(this, []),
            TokenAnalysisLinks = await tokenLinks.Applied(this, await Taken<TokenAnalysisLink>(tokenLinkCandidates, tokenLinks.AppliedDeleteIds)),
            PhraseAnalyses = await phraseAnalyses.Applied(this, []),
            PhraseAnalysisLinks = await phraseLinks.Applied(this, await Taken<PhraseAnalysisLink>(phraseLinkCandidates, phraseLinks.AppliedDeleteIds)),
        };

    /// <summary>The project's own fields, as stored.</summary>
    /// <exception cref="InvalidOperationException">If the project is not stored.</exception>
    public async Task<ProjectScope> ReadScope() =>
        await dataModel.GetLatest<InterlinearProject>(projectId) is { DeletedAt: null } project
            ? ProjectScope.Of(project)
            : throw new InvalidOperationException($"Project {projectId} is not stored");

    /// <summary>The project's <see cref="ProjectState"/>, read without returning its records.</summary>
    /// <exception cref="InvalidOperationException">If the project is not stored.</exception>
    public async Task<ProjectState> ReadState()
    {
        var segmentation = (await ReadScope()).Segmentation;
        var empty = segmentation is null or { RemovedVerseStarts.Count: 0, AddedStarts.Count: 0 }
            && !await Stores<SegmentAnalysis>()
            && !await Stores<SegmentAnalysisLink>()
            && !await Stores<TokenAnalysis>()
            && !await Stores<TokenAnalysisLink>()
            && !await Stores<PhraseAnalysis>()
            && !await Stores<PhraseAnalysisLink>();
        var freeTranslations = await Query<SegmentAnalysis, MultiString?>(q => q.Select(a => a.FreeTranslation));
        return new ProjectState(empty, freeTranslations.Any(text => text?.Values.Any(value => !IsBlank(value)) == true));
    }

    /// <summary>Every stored record.</summary>
    public async Task<TextAnalysis> ReadAll() => new(
        await Query<SegmentAnalysis>(q => q),
        await Query<SegmentAnalysisLink>(q => q),
        await Query<TokenAnalysis>(q => q),
        await Query<TokenAnalysisLink>(q => q),
        await Query<PhraseAnalysis>(q => q),
        await Query<PhraseAnalysisLink>(q => q));

    /// <summary>The token analyses stored under <paramref name="ids"/>.</summary>
    public Task<List<TokenAnalysis>> GetTokenAnalyses(IReadOnlyCollection<Guid> ids) => ByIds<TokenAnalysis>(ids);

    /// <summary>The phrase analyses stored under <paramref name="ids"/>.</summary>
    public Task<List<PhraseAnalysis>> GetPhraseAnalyses(IReadOnlyCollection<Guid> ids) => ByIds<PhraseAnalysis>(ids);

    /// <summary>The segment analyses stored under <paramref name="ids"/>.</summary>
    public Task<List<SegmentAnalysis>> GetSegmentAnalyses(IReadOnlyCollection<Guid> ids) => ByIds<SegmentAnalysis>(ids);

    /// <summary>The phrase links stored under <paramref name="ids"/>.</summary>
    public Task<List<PhraseAnalysisLink>> GetPhraseAnalysisLinks(IReadOnlyCollection<Guid> ids) => ByIds<PhraseAnalysisLink>(ids);

    /// <summary>The token links on any of <paramref name="tokenRefs"/>, and the phrase links touching any of them.</summary>
    public async Task<TokenLinks> FindLinksByToken(IReadOnlyCollection<string> tokenRefs)
    {
        var refs = tokenRefs.ToHashSet();
        var books = refs.Select(Refs.BookOf).ToList();
        var tokenLinks = await Query<TokenAnalysisLink>(q => q.Where(l => refs.Contains(l.TokenRef)));
        // Only a run's first token is a column, so the run's book narrows the phrase links read.
        var phraseLinksInBooks = await Query<PhraseAnalysisLink>(q => q.Where(l => books.Contains(l.BookCode)));
        var phraseLinks = phraseLinksInBooks.Where(l => l.Tokens.Any(t => refs.Contains(t.TokenRef))).ToList();
        return new TokenLinks(tokenLinks, phraseLinks);
    }

    /// <summary>The segment links on any of <paramref name="segmentIds"/>.</summary>
    public Task<List<SegmentAnalysisLink>> FindLinksBySegment(IReadOnlyCollection<string> segmentIds)
    {
        var ids = segmentIds.ToList();
        return Query<SegmentAnalysisLink>(q => q.Where(l => ids.Contains(l.SegmentId)));
    }

    /// <summary>
    /// The links of every kind to any of <paramref name="analysisIds"/>, limited to
    /// <paramref name="statuses"/> when given.
    /// </summary>
    public async Task<AnalysisLinks> FindLinksToAnalyses(IReadOnlyCollection<Guid> analysisIds, IReadOnlyCollection<AssignmentStatus>? statuses = null)
    {
        var ids = analysisIds.ToList();
        var wanted = statuses?.ToList();
        return new AnalysisLinks(
            await Query<TokenAnalysisLink>(q => ToAnalyses(q, ids, wanted)),
            await Query<PhraseAnalysisLink>(q => ToAnalyses(q, ids, wanted)),
            await Query<SegmentAnalysisLink>(q => ToAnalyses(q, ids, wanted)));
    }

    /// <summary>
    /// The links of every kind into any of <paramref name="bookCodes"/>, limited to
    /// <paramref name="statuses"/> when given.
    /// </summary>
    public async Task<AnalysisLinks> FindLinksInBooks(IReadOnlyCollection<string> bookCodes, IReadOnlyCollection<AssignmentStatus>? statuses = null)
    {
        var books = bookCodes.ToList();
        var wanted = statuses?.ToList();
        return new AnalysisLinks(
            await Query<TokenAnalysisLink>(q => InBooks(q, books, wanted)),
            await Query<PhraseAnalysisLink>(q => InBooks(q, books, wanted)),
            await Query<SegmentAnalysisLink>(q => InBooks(q, books, wanted)));
    }

    /// <summary>
    /// The codes of the books that links of every kind point into, each once and in no set order.
    /// A code need not be one of the canon's.
    /// </summary>
    public async Task<List<string>> FindLinkedBooks()
    {
        var books = new HashSet<string>();
        books.UnionWith(await Query<TokenAnalysisLink, string>(q => q.Select(l => l.BookCode).Distinct()));
        books.UnionWith(await Query<PhraseAnalysisLink, string>(q => q.Select(l => l.BookCode).Distinct()));
        books.UnionWith(await Query<SegmentAnalysisLink, string>(q => q.Select(l => l.BookCode).Distinct()));
        return books.ToList();
    }

    /// <summary>
    /// The token analyses whose surface text <see cref="Refs.NormalizeSurfaceForm"/> maps to one
    /// of <paramref name="normalizedForms"/>.
    /// </summary>
    public Task<List<TokenAnalysis>> FindTokenAnalysesByForm(IReadOnlyCollection<string> normalizedForms)
    {
        var forms = normalizedForms.ToList();
        return Query<TokenAnalysis>(q => q.Where(a => forms.Contains(a.NormalizedForm)));
    }

    /// <summary>
    /// The phrase analyses whose surface text <see cref="Refs.NormalizeSurfaceForm"/> maps to one
    /// of <paramref name="normalizedForms"/>.
    /// </summary>
    public Task<List<PhraseAnalysis>> FindPhraseAnalysesByForm(IReadOnlyCollection<string> normalizedForms)
    {
        var forms = normalizedForms.ToList();
        return Query<PhraseAnalysis>(q => q.Where(a => forms.Contains(a.NormalizedForm)));
    }

    /// <summary>
    /// How many tokens approve each of <paramref name="analysisIds"/>. A token approves the
    /// analysis that its approved link names. Where a token has several approved links naming
    /// stored payloads, the later-updated link wins, then the smaller id, as in the TypeScript pick
    /// rules. An id that no token approves is left out.
    /// </summary>
    public async Task<Dictionary<Guid, int>> CountApprovals(IReadOnlyCollection<Guid> analysisIds)
    {
        var wanted = analysisIds.ToHashSet();
        var tokenRefs = await DistinctTokenRefs(q => q.Where(l => l.Status == AssignmentStatus.Approved && wanted.Contains(l.AnalysisId)));
        if (tokenRefs.Count == 0) return [];
        // Every approved link on those tokens takes part in the tie-break, whichever payload it names.
        var approved = await ApprovalsOn(tokenRefs);
        var named = approved.Select(l => l.AnalysisId).Distinct().ToList();
        var stored = await StoredIds<TokenAnalysis>(named);

        var counts = new Dictionary<Guid, int>();
        foreach (var token in approved.Where(l => stored.Contains(l.AnalysisId)).GroupBy(l => l.TokenRef))
        {
            var picked = token.Aggregate((best, link) => PrefersLink(link, best) ? link : best);
            if (wanted.Contains(picked.AnalysisId)) counts[picked.AnalysisId] = counts.GetValueOrDefault(picked.AnalysisId) + 1;
        }
        return counts;
    }

    /// <summary>
    /// The approvals filed under each of <paramref name="normalizedForms"/>, by approving token
    /// ref, leaving out a form with none. A token approves the analysis that its approved link
    /// names. Where a token has several approved links naming stored payloads, the later-updated link
    /// wins, then the smaller id, as in the TypeScript pick rules. The approval is filed under that link's
    /// <see cref="TokenAnalysisLink.NormalizedForm"/>.
    /// </summary>
    public async Task<Dictionary<string, Dictionary<string, Guid>>> FindApprovalsByForm(IReadOnlyCollection<string> normalizedForms)
    {
        var wanted = normalizedForms.ToHashSet();
        var tokenRefs = await DistinctTokenRefs(q => q.Where(l => l.Status == AssignmentStatus.Approved && wanted.Contains(l.NormalizedForm)));
        if (tokenRefs.Count == 0) return [];
        // Every approved link on those tokens takes part in the tie-break, whichever form it reads.
        var approved = await ApprovalsOn(tokenRefs);
        var named = approved.Select(l => l.AnalysisId).Distinct().ToList();
        var stored = await StoredIds<TokenAnalysis>(named);

        var byForm = new Dictionary<string, Dictionary<string, Guid>>();
        foreach (var token in approved.Where(l => stored.Contains(l.AnalysisId)).GroupBy(l => l.TokenRef))
        {
            var picked = token.Aggregate((best, link) => PrefersLink(link, best) ? link : best);
            if (!wanted.Contains(picked.NormalizedForm)) continue;
            if (!byForm.TryGetValue(picked.NormalizedForm, out var byToken)) byForm[picked.NormalizedForm] = byToken = [];
            byToken[token.Key] = picked.AnalysisId;
        }
        return byForm;
    }

    /// <summary>
    /// Every token analysis, with totals of the token links to it. For each status, a summary lists
    /// at least <paramref name="placeCount"/> of its places, or all of them when it has fewer.
    /// </summary>
    public async Task<List<TokenAnalysisSummary>> SummarizeTokenAnalyses(int placeCount)
    {
        var analyses = await Query<TokenAnalysis>(q => q);
        var links = (await Query<TokenAnalysisLink, LinkedToken>(q => q
                .Where(l => l.Status == AssignmentStatus.Approved || l.Status == AssignmentStatus.Stale)
                .Select(l => new LinkedToken(l.AnalysisId, l.Status, l.TokenRef))))
            .ToLookup(l => l.AnalysisId);
        return analyses.Select(analysis =>
        {
            var approved = TokensWith(links[analysis.Id], AssignmentStatus.Approved);
            var stale = TokensWith(links[analysis.Id], AssignmentStatus.Stale);
            return new TokenAnalysisSummary(
                analysis,
                CountByBook(approved),
                CountByBook(stale),
                DocumentOrder.FirstVerses(approved, placeCount),
                DocumentOrder.FirstVerses(stale, placeCount));
        }).ToList();
    }

    /// <summary>
    /// How much text the analysis holds in each language, leaving out languages with none. Blank
    /// text counts as none.
    /// </summary>
    public async Task<Dictionary<string, LanguageTextCounts>> CountTextByTag()
    {
        var glosses = new Dictionary<string, int>();
        var freeTranslations = new Dictionary<string, int>();
        foreach (var analysis in await Query<TokenAnalysis>(q => q))
        {
            Tally(glosses, analysis.Gloss);
            foreach (var morpheme in analysis.Morphemes ?? []) Tally(glosses, morpheme.Gloss);
        }
        foreach (var gloss in await Query<PhraseAnalysis, MultiString?>(q => q.Select(a => a.Gloss))) Tally(glosses, gloss);
        foreach (var text in await Query<SegmentAnalysis, MultiString?>(q => q.Select(a => a.FreeTranslation))) Tally(freeTranslations, text);
        return glosses.Keys.Union(freeTranslations.Keys).ToDictionary(
            tag => tag,
            tag => new LanguageTextCounts(glosses.GetValueOrDefault(tag), freeTranslations.GetValueOrDefault(tag)));
    }

    /// <summary>
    /// The payloads holding text under <paramref name="tag"/>, blank text included: a token
    /// analysis's gloss or one of its morphemes', a phrase analysis's gloss, or a segment analysis's
    /// free translation.
    /// </summary>
    public async Task<AnalysisPayloads> FindPayloadsWithTextIn(string tag) => new(
        (await Query<TokenAnalysis>(q => q))
            .Where(a => HoldsTag(a.Gloss, tag) || (a.Morphemes ?? []).Any(m => HoldsTag(m.Gloss, tag)))
            .ToList(),
        (await Query<PhraseAnalysis>(q => q)).Where(a => HoldsTag(a.Gloss, tag)).ToList(),
        (await Query<SegmentAnalysis>(q => q)).Where(a => HoldsTag(a.FreeTranslation, tag)).ToList());

    private static bool HoldsTag(MultiString? text, string tag) => text?.ContainsKey(tag) == true;

    private sealed record LinkedToken(Guid AnalysisId, AssignmentStatus Status, string TokenRef);

    private static HashSet<string> TokensWith(IEnumerable<LinkedToken> links, AssignmentStatus status) =>
        links.Where(l => l.Status == status).Select(l => l.TokenRef).ToHashSet();

    private static Dictionary<string, int> CountByBook(IEnumerable<string> tokenRefs) =>
        tokenRefs.CountBy(Refs.BookOf).ToDictionary();

    private static void Tally(Dictionary<string, int> counts, MultiString? text)
    {
        foreach (var (tag, value) in text ?? [])
        {
            if (!IsBlank(value)) counts[tag] = counts.GetValueOrDefault(tag) + 1;
        }
    }

    /// <summary>
    /// Whether <paramref name="value"/> is blank as JavaScript's <c>trim</c> judges it. Unlike
    /// <see cref="char.IsWhiteSpace(char)"/>, <c>trim</c> strips U+FEFF and keeps U+0085.
    /// </summary>
    private static bool IsBlank(string value) => value.All(c => c == '\uFEFF' || (c != '\u0085' && char.IsWhiteSpace(c)));

    /// <summary>
    /// Whether <paramref name="link"/> beats <paramref name="rival"/> in an approval tie: the later
    /// update wins, then the smaller id, as the TypeScript pick rules compare them.
    /// </summary>
    private static bool PrefersLink(Approval link, Approval rival)
    {
        if (link.UpdatedAt != rival.UpdatedAt) return link.UpdatedAt > rival.UpdatedAt;
        return string.CompareOrdinal(link.Id.ToString(), rival.Id.ToString()) < 0;
    }

    /// <summary>The token refs of the links that <paramref name="filter"/> keeps, each once.</summary>
    private async Task<List<string>> DistinctTokenRefs(Func<IQueryable<TokenAnalysisLink>, IQueryable<TokenAnalysisLink>> filter) =>
        // A SQL DISTINCT lets SQLite walk the project's whole token index rather than sort.
        (await Query<TokenAnalysisLink, string>(q => filter(q).Select(l => l.TokenRef))).Distinct().ToList();

    /// <summary>The fields of an approved token link that approval counts and lookups read.</summary>
    private sealed record Approval(Guid Id, Guid AnalysisId, string TokenRef, string NormalizedForm, DateTimeOffset UpdatedAt);

    /// <summary>The approved links on <paramref name="tokenRefs"/>.</summary>
    private Task<List<Approval>> ApprovalsOn(List<string> tokenRefs) =>
        // A common form's tokens can hold thousands of links.
        Query<TokenAnalysisLink, Approval>(q => q
            .Where(l => l.Status == AssignmentStatus.Approved && tokenRefs.Contains(l.TokenRef))
            .Select(l => new Approval(l.Id, l.AnalysisId, l.TokenRef, l.NormalizedForm, l.UpdatedAt)));

    private static IQueryable<T> ToAnalyses<T>(IQueryable<T> links, List<Guid> ids, List<AssignmentStatus>? statuses)
        where T : AnalysisLink
    {
        var toAnalyses = links.Where(l => ids.Contains(l.AnalysisId));
        return statuses is null ? toAnalyses : toAnalyses.Where(l => statuses.Contains(l.Status));
    }

    private static IQueryable<T> InBooks<T>(IQueryable<T> links, List<string> books, List<AssignmentStatus>? statuses)
        where T : AnalysisLink
    {
        var inBooks = links.Where(l => books.Contains(l.BookCode));
        return statuses is null ? inBooks : inBooks.Where(l => statuses.Contains(l.Status));
    }

    /// <summary>This project's stored records of one kind under <paramref name="ids"/>.</summary>
    private async Task<List<T>> ByIds<T>(IReadOnlyCollection<Guid> ids) where T : AnalysisRecord, IObjectBase =>
        // Filtering on the project in SQL lets SQLite pick a project-leading index over the primary
        // key, and then it scans every record of the project.
        (await StoredInAnyProject<T>(ids)).Where(r => r.ProjectId == projectId).ToList();

    /// <summary>Those of <paramref name="ids"/> under which this project stores a record of one kind.</summary>
    private async Task<HashSet<Guid>> StoredIds<T>(IReadOnlyCollection<Guid> ids) where T : AnalysisRecord, IObjectBase =>
        // The project is checked after the read, as in ByIds.
        (await dataModel.QueryLatest<T, (Guid Id, Guid ProjectId)>(q => q.Where(e => ids.Contains(e.Id)).Select(e => new ValueTuple<Guid, Guid>(e.Id, e.ProjectId)))
            .ToListAsync())
        .Where(r => r.ProjectId == projectId).Select(r => r.Id).ToHashSet();

    /// <summary>Whether the project stores any record of one kind.</summary>
    private async Task<bool> Stores<T>() where T : AnalysisRecord, IObjectBase =>
        (await Query<T, Guid>(q => q.Select(r => r.Id).Take(1))).Count > 0;

    /// <summary>Runs <paramref name="apply"/> over this project's stored records of one kind.</summary>
    private Task<List<T>> Query<T>(Func<IQueryable<T>, IQueryable<T>> apply) where T : AnalysisRecord, IObjectBase =>
        Query<T, T>(apply);

    private Task<List<TResult>> Query<T, TResult>(Func<IQueryable<T>, IQueryable<TResult>> apply) where T : AnalysisRecord, IObjectBase =>
        dataModel.QueryLatest<T, TResult>(q => apply(q.Where(r => r.ProjectId == projectId))).ToListAsync().AsTask();

    /// <summary>The stored records of one kind under <paramref name="ids"/>, whichever project holds them.</summary>
    private Task<List<T>> StoredInAnyProject<T>(IReadOnlyCollection<Guid> ids) where T : AnalysisRecord, IObjectBase =>
        dataModel.QueryLatest<T>(q => q.Where(e => ids.Contains(e.Id))).ToListAsync().AsTask();

    /// <summary>The links of <paramref name="before"/>, other than those in <paramref name="deleted"/>, that are no longer stored.</summary>
    private async Task<List<T>> Taken<T>(List<T> before, IEnumerable<Guid> deleted) where T : AnalysisLink, IObjectBase
    {
        if (before.Count == 0) return before;
        var ids = before.Select(l => l.Id).ToList();
        var still = await StoredIds<T>(ids);
        still.UnionWith(deleted);
        return before.Where(l => !still.Contains(l.Id)).ToList();
    }

    /// <summary>
    /// Reads each deleted record that a create under one of <paramref name="unstoredCreateIds"/>
    /// brings back. Gives each, keyed by id, as it is stored now, with any patches made after its delete.
    /// </summary>
    /// <exception cref="ArgumentException">
    /// If an id is one that an interlinear project holds, or that a deleted record of another kind
    /// or project held. Harmony would bring a deleted record of another project back into this one,
    /// history and all, and throws on a create under another kind's id.
    /// </exception>
    private async Task<Dictionary<Guid, IObjectBase>> DeletedRecordsUnder(IKindChanges[] kinds, List<Guid> unstoredCreateIds)
    {
        var deleted = new Dictionary<Guid, IObjectBase>();
        if (unstoredCreateIds.Count == 0) return deleted;
        // One query reads the snapshots of all the ids, because a query per id makes undoing a large delete take tens of seconds.
        var latest = new Dictionary<Guid, ObjectSnapshot>();
        await foreach (var snapshot in db.Snapshots.AsNoTracking().Include(s => s.Commit)
                           .Where(s => unstoredCreateIds.Contains(s.EntityId)).DefaultOrder().AsAsyncEnumerable())
        {
            latest[snapshot.EntityId] = snapshot;
        }
        var kindOf = new Dictionary<Guid, IKindChanges>();
        foreach (var kind in kinds)
        {
            foreach (var id in kind.CreateIds) kindOf.TryAdd(id, kind);
        }
        foreach (var (id, snapshot) in latest)
        {
            var previous = snapshot.Entity;
            var kind = kindOf[id];
            var previousAs = kinds.FirstOrDefault(k => k.IsKindOf(previous))?.Name
                ?? (previous is InterlinearProject ? "interlinear project" : previous.GetType().Name);
            if (previousAs != kind.Name) throw new ArgumentException($"The {kind.Name} {id} has been stored as kind {previousAs}", "changes");
            if (previous is AnalysisRecord record && record.ProjectId != projectId)
            {
                throw new ArgumentException($"The {kind.Name} {id} has been stored in project {record.ProjectId}", "changes");
            }
            deleted[id] = previous;
        }
        return deleted;
    }

    /// <summary>
    /// Refuses a link naming another project's analysis, which this project's reads could not
    /// resolve and whose deletion would delete the link. Also refuses a link naming an analysis
    /// that the changes neither create nor leave stored; Harmony would create that link already
    /// deleted. Also refuses an update that keeps a link on an analysis that the changes delete;
    /// Harmony would delete that link with its analysis.
    /// </summary>
    private async Task AssertLinkedAnalysesStored(IKindChanges[] kinds)
    {
        var deletes = kinds.SelectMany(k => k.StoredDeleteIds(projectId)).ToHashSet();
        foreach (var kept in kinds.SelectMany(k => k.KeptLinks))
        {
            if (deletes.Contains(kept.AnalysisId))
            {
                throw new ArgumentException($"An update keeps the link {kept.Id} on analysis {kept.AnalysisId}, which the changes delete", nameof(kinds));
            }
        }
        var links = kinds.SelectMany(k => k.WrittenLinks).ToList();
        if (links.Count == 0) return;
        var createdAnalyses = kinds.SelectMany(k => k.CreatedAnalysisIds).ToHashSet();
        var analysisIds = links.Select(l => l.AnalysisId).Distinct().ToList();
        var projects = new Dictionary<Guid, Guid>();
        foreach (var analysis in (await StoredInAnyProject<TokenAnalysis>(analysisIds)).Cast<Analysis>()
                     .Concat(await StoredInAnyProject<PhraseAnalysis>(analysisIds))
                     .Concat(await StoredInAnyProject<SegmentAnalysis>(analysisIds)))
        {
            projects[analysis.Id] = analysis.ProjectId;
        }
        foreach (var link in links)
        {
            if (projects.TryGetValue(link.AnalysisId, out var analysisProject) && analysisProject != projectId)
            {
                throw new ArgumentException($"The link {link.Id} names analysis {link.AnalysisId}, stored in project {analysisProject}", nameof(kinds));
            }
            if (!createdAnalyses.Contains(link.AnalysisId) && (!projects.ContainsKey(link.AnalysisId) || deletes.Contains(link.AnalysisId)))
            {
                throw new ArgumentException($"The link {link.Id} names analysis {link.AnalysisId}, which will not be stored", nameof(kinds));
            }
        }
    }

    private static void AssertIdsDistinct(IEnumerable<IKindChanges> kinds)
    {
        var seen = new Dictionary<Guid, string>();
        foreach (var kind in kinds)
        {
            foreach (var id in kind.Ids)
            {
                if (seen.TryGetValue(id, out var first))
                {
                    throw new ArgumentException(first == kind.Name
                        ? $"The {kind.Name} {id} is named more than once in one change set"
                        : $"{id} is named as a {first} and as a {kind.Name} in one change set");
                }
                seen[id] = kind.Name;
            }
        }
    }

    /// <summary>One record kind's part of a change set, turned into Harmony changes.</summary>
    private interface IKindChanges
    {
        string Name { get; }

        /// <summary>Every id the changes name, created, updated or deleted.</summary>
        IEnumerable<Guid> Ids { get; }

        IEnumerable<Guid> CreateIds { get; }

        IEnumerable<Guid> UpdateIds { get; }

        IEnumerable<Guid> DeleteIds { get; }

        /// <summary>
        /// The ids that the changes delete under this kind, of records stored in <paramref name="projectId"/>.
        /// Empty until <see cref="LoadStored"/> has run.
        /// </summary>
        IEnumerable<Guid> StoredDeleteIds(Guid projectId);

        /// <summary>The ids of the stored records that the changes delete. Empty until <see cref="AddDeletes"/> has run.</summary>
        IEnumerable<Guid> AppliedDeleteIds { get; }

        /// <summary>
        /// The links of this kind that the changes create, and the stored ones that an update moves
        /// to another analysis, as the update leaves them. An update that keeps its analysis leaves
        /// the link's analysis id unwritten. So the stored id stands. Holds no update until
        /// <see cref="LoadStored"/> has run.
        /// </summary>
        IEnumerable<AnalysisLink> WrittenLinks { get; }

        /// <summary>
        /// The stored links of this kind that an update leaves on their analysis, as stored. Empty
        /// until <see cref="LoadStored"/> has run.
        /// </summary>
        IEnumerable<AnalysisLink> KeptLinks { get; }

        /// <summary>The ids of the analyses of this kind that the changes create.</summary>
        IEnumerable<Guid> CreatedAnalysisIds { get; }

        bool IsKindOf(IObjectBase entity);

        /// <summary>
        /// Loads the records of this kind stored under any of <paramref name="allWrittenIds"/>,
        /// whichever kind creates or updates them and whichever project holds them, or under an id
        /// that this kind's changes delete. Files their ids under this kind in
        /// <paramref name="storedKinds"/>.
        /// </summary>
        Task LoadStored(AnalysisRepository repository, IReadOnlyCollection<Guid> allWrittenIds, Dictionary<Guid, string> storedKinds);

        /// <summary>
        /// Adds the changes of this kind to <paramref name="into"/>. A create under an id in
        /// <paramref name="deleted"/> writes the fields that differ from that record's stored state, then brings the record back.
        /// </summary>
        /// <exception cref="ArgumentException">
        /// If a create or update names another project, a create's id is stored, or an update's id
        /// is stored as another kind or in another project.
        /// </exception>
        void AddWrites(List<IChange> into, Guid projectId, IReadOnlyDictionary<Guid, string> storedKinds,
            IReadOnlyDictionary<Guid, IObjectBase> deleted);

        /// <summary>Adds a delete for each record of this kind that the changes delete and this project stores.</summary>
        void AddDeletes(List<IChange> into, Guid projectId);
    }

    private sealed class KindChanges<T>(
        string name,
        RecordChanges<T>? changes,
        Func<T, IChange> create,
        Func<T, T, IChange?> diff,
        Func<Guid, IChange> delete,
        Func<Guid, IChange> undelete) : IKindChanges where T : AnalysisRecord, IObjectBase
    {
        private Dictionary<Guid, T> _stored = [];
        private readonly List<Guid> _putIds = [];
        private readonly List<Guid> _deleteIds = [];

        public string Name => name;

        public IEnumerable<Guid> CreateIds => changes?.Creates.Select(r => r.Id) ?? [];

        public IEnumerable<Guid> UpdateIds => changes?.Updates.Select(u => u.After.Id) ?? [];

        public IEnumerable<Guid> DeleteIds => changes?.Deletes.Select(r => r.Id) ?? [];

        public IEnumerable<Guid> Ids => CreateIds.Concat(UpdateIds).Concat(DeleteIds);

        public IEnumerable<Guid> AppliedDeleteIds => _deleteIds;

        public IEnumerable<Guid> StoredDeleteIds(Guid projectId) =>
            DeleteIds.Where(id => _stored.TryGetValue(id, out var stored) && stored.ProjectId == projectId);

        public IEnumerable<AnalysisLink> WrittenLinks =>
            changes?.Creates.OfType<AnalysisLink>().Concat(changes.Updates
                .Where(u => u is { Before: AnalysisLink before, After: AnalysisLink after } && before.AnalysisId != after.AnalysisId
                    && _stored.ContainsKey(u.After.Id))
                .Select(u => u.After).OfType<AnalysisLink>()) ?? [];

        public IEnumerable<AnalysisLink> KeptLinks =>
            changes?.Updates
                .Where(u => u is { Before: AnalysisLink before, After: AnalysisLink after } && before.AnalysisId == after.AnalysisId)
                .Select(u => _stored.GetValueOrDefault(u.After.Id))
                .OfType<AnalysisLink>() ?? [];

        public IEnumerable<Guid> CreatedAnalysisIds => changes?.Creates.OfType<Analysis>().Select(a => a.Id) ?? [];

        public bool IsKindOf(IObjectBase entity) => entity is T;

        public async Task LoadStored(AnalysisRepository repository, IReadOnlyCollection<Guid> allWrittenIds, Dictionary<Guid, string> storedKinds)
        {
            var ids = allWrittenIds.Concat(DeleteIds).Distinct().ToList();
            if (ids.Count == 0) return;
            _stored = (await repository.StoredInAnyProject<T>(ids)).ToDictionary(e => e.Id);
            foreach (var id in _stored.Keys) storedKinds[id] = name;
        }

        public void AddWrites(List<IChange> into, Guid projectId, IReadOnlyDictionary<Guid, string> storedKinds,
            IReadOnlyDictionary<Guid, IObjectBase> deleted)
        {
            if (changes is null) return;
            foreach (var record in changes.Creates)
            {
                AssertInProject(record, projectId);
                if (storedKinds.TryGetValue(record.Id, out var storedAs))
                {
                    throw new ArgumentException(storedAs == name
                        ? $"The {name} {record.Id} is stored"
                        : $"The {name} {record.Id} is stored as a {storedAs}", nameof(changes));
                }
                if (deleted.GetValueOrDefault(record.Id) is T asDeleted)
                {
                    // Patched first: a patch that moves a link must land before the undelete checks
                    // whether the link's analysis is deleted.
                    if (diff(asDeleted, record) is { } patch) into.Add(patch);
                    into.Add(undelete(record.Id));
                }
                else into.Add(create(record));
                _putIds.Add(record.Id);
            }
            foreach (var (before, after) in changes.Updates)
            {
                if (before.Id != after.Id)
                {
                    throw new ArgumentException($"An update of the {name} {after.Id} reads as record {before.Id}", nameof(changes));
                }
                AssertInProject(after, projectId);
                if (storedKinds.TryGetValue(after.Id, out var storedAs) && storedAs != name)
                {
                    throw new ArgumentException($"The {name} {after.Id} is stored as a {storedAs}", nameof(changes));
                }
                if (!_stored.TryGetValue(after.Id, out var current)) continue;
                if (current.ProjectId != projectId)
                {
                    throw new ArgumentException($"The {name} {after.Id} is stored in project {current.ProjectId}", nameof(changes));
                }
                if (diff(before, after) is not { } patch) continue;
                into.Add(patch);
                _putIds.Add(after.Id);
            }
        }

        public void AddDeletes(List<IChange> into, Guid projectId)
        {
            if (changes is null) return;
            _deleteIds.AddRange(StoredDeleteIds(projectId));
            into.AddRange(_deleteIds.Select(delete));
        }

        /// <summary>
        /// What the commit of this kind's changes changed in this kind, or null when it changed
        /// none. Each record in <paramref name="taken"/> is reported as deleted and as
        /// taken. Each record in <see cref="AppliedRecords{T}.Puts"/> is read as stored. Each record in
        /// <see cref="AppliedRecords{T}.Removed"/> is as loaded before the commit.
        /// </summary>
        public async Task<AppliedRecords<T>?> Applied(AnalysisRepository repository, IReadOnlyList<T> taken)
        {
            // A later-dated create may have brought back a record that this commit deleted.
            var revived = _deleteIds.Count == 0 ? [] : (await repository.StoredInAnyProject<T>(_deleteIds)).Select(r => r.Id).ToHashSet();
            var removed = _deleteIds.Where(id => !revived.Contains(id)).Select(id => _stored[id]).Concat(taken).ToList();
            if (_putIds.Count == 0 && removed.Count == 0) return null;
            var puts = _putIds.Count == 0 ? [] : await repository.StoredInAnyProject<T>(_putIds);
            return new AppliedRecords<T>(puts, removed.Select(r => r.Id).ToList())
            {
                Removed = removed.Count == 0 ? null : removed,
                Taken = taken.Count == 0 ? null : taken,
            };
        }

        private void AssertInProject(T record, Guid projectId)
        {
            if (record.ProjectId != Guid.Empty && record.ProjectId != projectId)
            {
                throw new ArgumentException($"The {name} {record.Id} names project {record.ProjectId}, not {projectId}", nameof(changes));
            }
        }
    }
}
