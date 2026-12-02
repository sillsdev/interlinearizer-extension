using Interlinearizer.Crdt.Changes;
using Microsoft.EntityFrameworkCore;
using Interlinearizer.Crdt.Entities;
using SIL.Harmony;
using SIL.Harmony.Changes;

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
    /// Applies <paramref name="changes"/> as one commit, so whole or not at all. A put of a record
    /// not stored creates it in this project. A put of one stored replaces it whole, or, when
    /// <paramref name="putMode"/> asks for a patch, writes only the fields that differ from the
    /// stored record and nothing when none does. The timestamps a put carries are ignored, because
    /// the commit stamps them. A delete of a record not stored, or stored in another project, is
    /// skipped. A change set that changes nothing writes no commit.
    /// </summary>
    /// <returns>
    /// What the commit changed, under the change set's intent: each record that it left stored, as
    /// stored, and the id of each record that it deleted. The deleted ids include the links that a
    /// deleted analysis took with it. A skipped delete, and a patch that wrote nothing, are left out.
    /// </returns>
    /// <exception cref="ArgumentException">
    /// If an id appears more than once in the changes, in one record kind or across kinds; if a
    /// put's id is or was stored as a record of another kind or in another project; if a put names
    /// a project other than this one; or if a link names an analysis stored in another project, or
    /// one that will not be stored once the changes apply.
    /// Nothing is applied. Harmony keeps every entity in one table, so two records cannot share an
    /// id across kinds or projects, and a put under a deleted record's id brings that record back.
    /// </exception>
    public async Task<ChangeSet> Apply(ChangeSet changes, PutMode putMode = PutMode.Replace)
    {
        var kinds = new IKindChanges[]
        {
            new KindChanges<SegmentAnalysis>("segment analysis", changes.SegmentAnalyses,
                a => new CreateSegmentAnalysisChange(a, projectId),
                a => new ReplaceSegmentAnalysisChange(a),
                PatchSegmentAnalysisChange.Diff,
                id => new DeleteChange<SegmentAnalysis>(id)),
            new KindChanges<TokenAnalysis>("token analysis", changes.TokenAnalyses,
                a => new CreateTokenAnalysisChange(a, projectId),
                a => new ReplaceTokenAnalysisChange(a),
                PatchTokenAnalysisChange.Diff,
                id => new DeleteChange<TokenAnalysis>(id)),
            new KindChanges<PhraseAnalysis>("phrase analysis", changes.PhraseAnalyses,
                a => new CreatePhraseAnalysisChange(a, projectId),
                a => new ReplacePhraseAnalysisChange(a),
                PatchPhraseAnalysisChange.Diff,
                id => new DeleteChange<PhraseAnalysis>(id)),
            new KindChanges<SegmentAnalysisLink>("segment analysis link", changes.SegmentAnalysisLinks,
                l => new CreateSegmentAnalysisLinkChange(l, projectId),
                l => new ReplaceSegmentAnalysisLinkChange(l),
                PatchSegmentAnalysisLinkChange.Diff,
                id => new DeleteChange<SegmentAnalysisLink>(id)),
            new KindChanges<TokenAnalysisLink>("token analysis link", changes.TokenAnalysisLinks,
                l => new CreateTokenAnalysisLinkChange(l, projectId),
                l => new ReplaceTokenAnalysisLinkChange(l),
                PatchTokenAnalysisLinkChange.Diff,
                id => new DeleteChange<TokenAnalysisLink>(id)),
            new KindChanges<PhraseAnalysisLink>("phrase analysis link", changes.PhraseAnalysisLinks,
                l => new CreatePhraseAnalysisLinkChange(l, projectId),
                l => new ReplacePhraseAnalysisLinkChange(l),
                PatchPhraseAnalysisLinkChange.Diff,
                id => new DeleteChange<PhraseAnalysisLink>(id)),
        };
        AssertIdsDistinct(kinds);

        var putIds = kinds.SelectMany(k => k.PutIds).ToList();
        var storedKinds = new Dictionary<Guid, string>();
        foreach (var kind in kinds) await kind.LoadStored(this, putIds, storedKinds);
        await AssertUnstoredIdsReusable(kinds, putIds.Where(id => !storedKinds.ContainsKey(id)).ToList());
        await AssertLinkedAnalysesStored(kinds);
        var harmonyChanges = new List<IChange>();
        foreach (var kind in kinds) kind.AddPuts(harmonyChanges, putMode, projectId, storedKinds);
        // Links go before analyses, and every put before any delete, so that a delete cascades
        // only onto the links that the changes leave on the analysis.
        foreach (var kind in kinds.Reverse()) kind.AddDeletes(harmonyChanges, projectId);
        if (harmonyChanges.Count == 0) return new ChangeSet { Intent = changes.Intent };

        var commit = await dataModel.AddChanges(client.Id, harmonyChanges, new CommitMetadata { [IntentMetadataKey] = changes.Intent });
        return await ChangedBy(commit, changes.Intent);
    }

    /// <summary>
    /// The records that <paramref name="commit"/> changed, as a change set. A record
    /// deleted before the commit, whose snapshot a cascade rewrote, is left out.
    /// </summary>
    private async Task<ChangeSet> ChangedBy(Commit commit, string intent)
    {
        var records = (await db.Snapshots.Where(s => s.CommitId == commit.Id).ToListAsync())
            .Select(s => s.Entity.DbObject)
            .OfType<AnalysisRecord>()
            .Where(r => r.DeletedAt is null || r.DeletedAt == commit.DateTime)
            .ToList();
        return new ChangeSet
        {
            Intent = intent,
            SegmentAnalyses = Changed<SegmentAnalysis>(records),
            SegmentAnalysisLinks = Changed<SegmentAnalysisLink>(records),
            TokenAnalyses = Changed<TokenAnalysis>(records),
            TokenAnalysisLinks = Changed<TokenAnalysisLink>(records),
            PhraseAnalyses = Changed<PhraseAnalysis>(records),
            PhraseAnalysisLinks = Changed<PhraseAnalysisLink>(records),
        };
    }

    /// <summary>The changes of one kind among <paramref name="records"/>, or null when there are none.</summary>
    private static RecordChanges<T>? Changed<T>(List<AnalysisRecord> records) where T : AnalysisRecord
    {
        var ofKind = records.OfType<T>().ToList();
        if (ofKind.Count == 0) return null;
        return new RecordChanges<T>(
            ofKind.Where(r => r.DeletedAt is null).ToList(),
            ofKind.Where(r => r.DeletedAt is not null).Select(r => r.Id).ToList());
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

    /// <summary>The links of every kind to any of <paramref name="analysisIds"/>.</summary>
    public async Task<AnalysisLinks> FindLinksToAnalyses(IReadOnlyCollection<Guid> analysisIds)
    {
        var ids = analysisIds.ToList();
        return new AnalysisLinks(
            await Query<TokenAnalysisLink>(q => q.Where(l => ids.Contains(l.AnalysisId))),
            await Query<PhraseAnalysisLink>(q => q.Where(l => ids.Contains(l.AnalysisId))),
            await Query<SegmentAnalysisLink>(q => q.Where(l => ids.Contains(l.AnalysisId))));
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
    /// stored payloads, <see cref="PrefersLink"/> picks one. An id that no token approves is left
    /// out.
    /// </summary>
    public async Task<Dictionary<Guid, int>> CountApprovals(IReadOnlyCollection<Guid> analysisIds)
    {
        var wanted = analysisIds.ToHashSet();
        var tokenRefs = await Query<TokenAnalysisLink, string>(q => q
            .Where(l => l.Status == AssignmentStatus.Approved && wanted.Contains(l.AnalysisId))
            .Select(l => l.TokenRef)
            .Distinct());
        if (tokenRefs.Count == 0) return [];
        // Every approved link on those tokens takes part in the tie-break, whichever payload it names.
        var approved = await Query<TokenAnalysisLink>(q => q
            .Where(l => l.Status == AssignmentStatus.Approved && tokenRefs.Contains(l.TokenRef)));
        var named = approved.Select(l => l.AnalysisId).Distinct().ToList();
        var stored = (await Query<TokenAnalysis, Guid>(q => q.Where(a => named.Contains(a.Id)).Select(a => a.Id))).ToHashSet();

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
    /// names. Where a token has several approved links naming stored payloads,
    /// <see cref="PrefersLink"/> picks one. The approval is filed under that link's
    /// <see cref="TokenAnalysisLink.NormalizedForm"/>.
    /// </summary>
    public async Task<Dictionary<string, Dictionary<string, Guid>>> FindApprovalsByForm(IReadOnlyCollection<string> normalizedForms)
    {
        var wanted = normalizedForms.ToHashSet();
        var tokenRefs = await Query<TokenAnalysisLink, string>(q => q
            .Where(l => l.Status == AssignmentStatus.Approved && wanted.Contains(l.NormalizedForm))
            .Select(l => l.TokenRef)
            .Distinct());
        if (tokenRefs.Count == 0) return [];
        // Every approved link on those tokens takes part in the tie-break, whichever form it reads.
        var approved = await Query<TokenAnalysisLink>(q => q
            .Where(l => l.Status == AssignmentStatus.Approved && tokenRefs.Contains(l.TokenRef)));
        var named = approved.Select(l => l.AnalysisId).Distinct().ToList();
        var stored = (await Query<TokenAnalysis, Guid>(q => q.Where(a => named.Contains(a.Id)).Select(a => a.Id))).ToHashSet();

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
    /// Whether <paramref name="link"/> beats <paramref name="rival"/> where one link must be
    /// picked from several, as an approval tie picks: the later update, then the smaller id, as
    /// the TypeScript pick rules compare them.
    /// </summary>
    public static bool PrefersLink(AnalysisLink link, AnalysisLink rival)
    {
        if (link.UpdatedAt != rival.UpdatedAt) return link.UpdatedAt > rival.UpdatedAt;
        return string.CompareOrdinal(link.Id.ToString(), rival.Id.ToString()) < 0;
    }

    private static IQueryable<T> InBooks<T>(IQueryable<T> links, List<string> books, List<AssignmentStatus>? statuses)
        where T : AnalysisLink
    {
        var inBooks = links.Where(l => books.Contains(l.BookCode));
        return statuses is null ? inBooks : inBooks.Where(l => statuses.Contains(l.Status));
    }

    private Task<List<T>> ByIds<T>(IReadOnlyCollection<Guid> ids) where T : AnalysisRecord, IObjectBase
    {
        var wanted = ids.ToList();
        return Query<T>(q => q.Where(e => wanted.Contains(e.Id)));
    }

    /// <summary>Runs <paramref name="apply"/> over this project's stored records of one kind.</summary>
    private Task<List<T>> Query<T>(Func<IQueryable<T>, IQueryable<T>> apply) where T : AnalysisRecord, IObjectBase =>
        Query<T, T>(apply);

    private Task<List<TResult>> Query<T, TResult>(Func<IQueryable<T>, IQueryable<TResult>> apply) where T : AnalysisRecord, IObjectBase =>
        dataModel.QueryLatest<T, TResult>(q => apply(q.Where(r => r.ProjectId == projectId))).ToListAsync().AsTask();

    /// <summary>The stored records of one kind under <paramref name="ids"/>, whichever project holds them.</summary>
    private Task<List<T>> StoredInAnyProject<T>(IReadOnlyCollection<Guid> ids) where T : AnalysisRecord, IObjectBase =>
        dataModel.QueryLatest<T>(q => q.Where(e => ids.Contains(e.Id))).ToListAsync().AsTask();

    /// <summary>
    /// Refuses a put under an id that an interlinear project holds, or that a deleted record of
    /// another kind or project held. Harmony would bring a deleted record back as the put's kind and
    /// project, history and all.
    /// </summary>
    private async Task AssertUnstoredIdsReusable(IKindChanges[] kinds, List<Guid> unstoredPutIds)
    {
        if (unstoredPutIds.Count == 0) return;
        var everStored = await db.Snapshots.Where(s => unstoredPutIds.Contains(s.EntityId)).Select(s => s.EntityId).Distinct().ToListAsync();
        foreach (var id in everStored)
        {
            var previous = (await dataModel.GetLatestSnapshotByObjectId(id)).Entity;
            var kind = kinds.First(k => k.PutIds.Contains(id));
            var previousAs = kinds.FirstOrDefault(k => k.IsKindOf(previous))?.Name
                ?? (previous is InterlinearProject ? "interlinear project" : previous.GetType().Name);
            if (previousAs != kind.Name) throw new ArgumentException($"The {kind.Name} {id} has been stored as kind {previousAs}", "changes");
            if (previous is AnalysisRecord record && record.ProjectId != projectId)
            {
                throw new ArgumentException($"The {kind.Name} {id} has been stored in project {record.ProjectId}", "changes");
            }
        }
    }

    /// <summary>
    /// Refuses a link naming another project's analysis, which this project's reads could not
    /// resolve and whose deletion would delete the link. Also refuses a link naming an analysis
    /// that the changes neither put nor leave stored; Harmony would create that link already
    /// deleted.
    /// </summary>
    private async Task AssertLinkedAnalysesStored(IKindChanges[] kinds)
    {
        var links = kinds.SelectMany(k => k.PutLinks).ToList();
        if (links.Count == 0) return;
        var putAnalyses = kinds.SelectMany(k => k.PutAnalysisIds).ToHashSet();
        var deletes = kinds.SelectMany(k => k.DeleteIds).ToHashSet();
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
                throw new ArgumentException($"The link {link.Id} names analysis {link.AnalysisId}, stored in project {analysisProject}", "changes");
            }
            if (!putAnalyses.Contains(link.AnalysisId) && (!projects.ContainsKey(link.AnalysisId) || deletes.Contains(link.AnalysisId)))
            {
                throw new ArgumentException($"The link {link.Id} names analysis {link.AnalysisId}, which will not be stored", "changes");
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

        /// <summary>Every id the changes name, put or deleted.</summary>
        IEnumerable<Guid> Ids { get; }

        IEnumerable<Guid> PutIds { get; }

        IEnumerable<Guid> DeleteIds { get; }

        /// <summary>The puts of this kind that are links.</summary>
        IEnumerable<AnalysisLink> PutLinks { get; }

        /// <summary>The ids of the puts of this kind that are analyses.</summary>
        IEnumerable<Guid> PutAnalysisIds { get; }

        bool IsKindOf(IObjectBase entity);

        /// <summary>
        /// Loads the records of this kind stored under any of <paramref name="allPutIds"/>, whichever
        /// kind puts them and whichever project holds them, or deleted here, and files their ids
        /// under this kind in <paramref name="storedKinds"/>.
        /// </summary>
        Task LoadStored(AnalysisRepository repository, IReadOnlyCollection<Guid> allPutIds, Dictionary<Guid, string> storedKinds);

        /// <exception cref="ArgumentException">
        /// If a put names another project, or its id is stored as another kind or in another project.
        /// </exception>
        void AddPuts(List<IChange> into, PutMode putMode, Guid projectId, IReadOnlyDictionary<Guid, string> storedKinds);

        /// <summary>Adds a delete for each record of this kind that the changes delete and this project stores.</summary>
        void AddDeletes(List<IChange> into, Guid projectId);
    }

    private sealed class KindChanges<T>(
        string name,
        RecordChanges<T>? changes,
        Func<T, IChange> create,
        Func<T, IChange> replace,
        Func<T, T, IChange?> diff,
        Func<Guid, IChange> delete) : IKindChanges where T : AnalysisRecord, IObjectBase
    {
        private Dictionary<Guid, T> _stored = [];

        public string Name => name;

        public IEnumerable<Guid> PutIds => changes?.Puts.Select(r => r.Id) ?? [];

        public IEnumerable<Guid> DeleteIds => changes?.Deletes ?? [];

        public IEnumerable<Guid> Ids => PutIds.Concat(DeleteIds);

        public IEnumerable<AnalysisLink> PutLinks => changes?.Puts.OfType<AnalysisLink>() ?? [];

        public IEnumerable<Guid> PutAnalysisIds => changes?.Puts.OfType<Analysis>().Select(a => a.Id) ?? [];

        public bool IsKindOf(IObjectBase entity) => entity is T;

        public async Task LoadStored(AnalysisRepository repository, IReadOnlyCollection<Guid> allPutIds, Dictionary<Guid, string> storedKinds)
        {
            var ids = allPutIds.Concat(changes?.Deletes ?? []).Distinct().ToList();
            if (ids.Count == 0) return;
            _stored = (await repository.StoredInAnyProject<T>(ids)).ToDictionary(e => e.Id);
            foreach (var id in _stored.Keys) storedKinds[id] = name;
        }

        public void AddPuts(List<IChange> into, PutMode putMode, Guid projectId, IReadOnlyDictionary<Guid, string> storedKinds)
        {
            if (changes is null) return;
            foreach (var put in changes.Puts)
            {
                if (put.ProjectId != Guid.Empty && put.ProjectId != projectId)
                {
                    throw new ArgumentException($"The {name} {put.Id} names project {put.ProjectId}, not {projectId}", nameof(changes));
                }
                if (storedKinds.TryGetValue(put.Id, out var storedAs) && storedAs != name)
                {
                    throw new ArgumentException($"The {name} {put.Id} is stored as a {storedAs}", nameof(changes));
                }
                if (!_stored.TryGetValue(put.Id, out var current)) into.Add(create(put));
                else if (current.ProjectId != projectId)
                {
                    throw new ArgumentException($"The {name} {put.Id} is stored in project {current.ProjectId}", nameof(changes));
                }
                else if (putMode == PutMode.Replace) into.Add(replace(put));
                else if (diff(current, put) is { } patch) into.Add(patch);
            }
        }

        public void AddDeletes(List<IChange> into, Guid projectId)
        {
            if (changes is null) return;
            into.AddRange(changes.Deletes
                .Where(id => _stored.TryGetValue(id, out var stored) && stored.ProjectId == projectId)
                .Select(delete));
        }
    }
}
