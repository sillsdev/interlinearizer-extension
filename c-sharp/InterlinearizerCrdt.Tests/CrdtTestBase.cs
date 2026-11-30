using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using SIL.Harmony.Config;

namespace Interlinearizer.Crdt.Tests;

/// <summary>
/// An interlinearizer Harmony model over an in-memory database, with commit times the test
/// controls, holding the project <see cref="ProjectId"/> that <see cref="Repository"/> serves
/// and the fixtures belong to. Each test gets its own instance.
/// </summary>
public abstract class CrdtTestBase : IAsyncDisposable
{
    private static int _instanceCount;

    /// <summary>The project every test starts with, created in its first commit.</summary>
    protected static readonly Guid ProjectId = Fixtures.ProjectId;

    private readonly ServiceProvider _services;
    private readonly MockTimeProvider _timeProvider = new();
    // Each instance starts at its own hour, so that two models in one test never share a time.
    private DateTimeOffset _currentDate =
        new DateTimeOffset(2000, 1, 1, 0, 0, 0, TimeSpan.Zero).AddHours(Interlocked.Increment(ref _instanceCount));

    protected readonly Guid ClientId = Guid.NewGuid();
    protected readonly DataModel DataModel;
    protected readonly InterlinearizerCrdtDbContext DbContext;
    protected readonly HarmonyConfig HarmonyConfig;
    protected readonly AnalysisRepository Repository;

    protected CrdtTestBase()
    {
        var connection = new SqliteConnection("Data Source=:memory:");
        _services = new ServiceCollection()
            .AddInterlinearizerCrdt(builder => builder.UseSqlite(connection, true))
            .Configure<HarmonyConfig>(config => config.AlwaysValidateCommits = true)
            .Replace(ServiceDescriptor.Singleton<IHybridDateTimeProvider>(_timeProvider))
            .BuildServiceProvider();
        HarmonyConfig = _services.GetRequiredService<Microsoft.Extensions.Options.IOptions<HarmonyConfig>>().Value;
        DbContext = _services.GetRequiredService<InterlinearizerCrdtDbContext>();
        DbContext.Database.OpenConnection();
        // Through the migrations, as a real database is, so a test fails where they lag the model.
        DbContext.Database.Migrate();
        DataModel = _services.GetRequiredService<DataModel>();
        Repository = RepositoryFor(ProjectId);
    }

    [Before(Test)]
    public async Task CreateTheProject() => await CreateProject(ProjectId);

    /// <summary>Creates a project in the next commit, for records to belong to.</summary>
    protected Task<Commit> CreateProject(Guid projectId) =>
        WriteNextChange(new CreateInterlinearProjectChange(projectId) { Name = "test project" });

    /// <summary>A repository over the same database serving <paramref name="projectId"/>.</summary>
    protected AnalysisRepository RepositoryFor(Guid projectId) => new(DataModel, DbContext, new ClientIdentity(ClientId), projectId);

    /// <summary>The projects of the database.</summary>
    protected InterlinearProjects Projects => new(DataModel, DbContext, new ClientIdentity(ClientId));

    /// <summary>Applies through the repository at the next commit time, returning what the apply reports.</summary>
    protected Task<AppliedChangeSet> ApplyNext(ChangeSet changes) => ApplyAt(NextDate(), changes);

    /// <summary>
    /// Applies through the repository at <paramref name="dateTime"/>, which may be earlier than
    /// commits already made, as a commit a sync delivers late would be.
    /// </summary>
    protected async Task<AppliedChangeSet> ApplyAt(DateTimeOffset dateTime, ChangeSet changes)
    {
        // An apply may roll back its commit and redo it; the redo keeps this date.
        _timeProvider.HoldDateTime(dateTime);
        return await ApplyWithHeldDate(changes);
    }

    /// <summary>
    /// Applies through the repository at <paramref name="dateTime"/>, and dates a redo of a
    /// rolled-back commit at <paramref name="redoAt"/>, as Harmony's clock would.
    /// </summary>
    protected async Task<AppliedChangeSet> ApplyAt(DateTimeOffset dateTime, DateTimeOffset redoAt, ChangeSet changes)
    {
        _timeProvider.HoldDateTime(dateTime, redoAt);
        return await ApplyWithHeldDate(changes);
    }

    private async Task<AppliedChangeSet> ApplyWithHeldDate(ChangeSet changes)
    {
        try
        {
            return await Repository.Apply(changes);
        }
        finally
        {
            _timeProvider.ClearNextDateTime();
        }
    }

    /// <summary>The time the next commit will be made at, one day after the last.</summary>
    protected DateTimeOffset NextDate() => _currentDate = _currentDate.AddDays(1);

    protected async Task<Commit> WriteNextChange(IChange change) => await WriteNextChange([change]);

    protected async Task<Commit> WriteNextChange(IEnumerable<IChange> changes) =>
        await WriteChangeAt(NextDate(), changes);

    protected async Task<Commit> WriteChangeAt(DateTimeOffset dateTime, IEnumerable<IChange> changes)
    {
        _timeProvider.SetNextDateTime(dateTime);
        return await DataModel.AddChanges(ClientId, changes);
    }

    /// <summary>A commit dated before <paramref name="commit"/>, as one synced late would be.</summary>
    protected async Task<Commit> WriteChangeBefore(Commit commit, IChange change) =>
        await WriteChangeAt(commit.DateTime.AddHours(-1), [change]);

    public async ValueTask DisposeAsync()
    {
        await _services.DisposeAsync();
        GC.SuppressFinalize(this);
    }

    private class MockTimeProvider : IHybridDateTimeProvider
    {
        private HybridDateTime? _next;

        public void SetNextDateTime(DateTimeOffset dateTime) => _next = new HybridDateTime(dateTime, 0);

        private bool _holdNext;
        private HybridDateTime? _thenHold;

        /// <summary>
        /// Dates the next commit at <paramref name="dateTime"/>, and every later one at
        /// <paramref name="thenHold"/>, until <see cref="ClearNextDateTime"/>. Without
        /// <paramref name="thenHold"/>, every later commit is dated at <paramref name="dateTime"/> too.
        /// </summary>
        public void HoldDateTime(DateTimeOffset dateTime, DateTimeOffset? thenHold = null)
        {
            _next = new HybridDateTime(dateTime, 0);
            _thenHold = thenHold is { } then ? new HybridDateTime(then, 0) : null;
            _holdNext = true;
        }

        public void ClearNextDateTime()
        {
            _next = null;
            _thenHold = null;
            _holdNext = false;
        }

        public HybridDateTime GetDateTime()
        {
            if (_next is null) return new HybridDateTime(DateTimeOffset.UtcNow, 0);
            var result = _next;
            if (!_holdNext) _next = null;
            else if (_thenHold is not null) (_next, _thenHold) = (_thenHold, null);
            return result;
        }

        public void TakeLatestTime(IEnumerable<HybridDateTime> times)
        {
        }
    }
}
