using System.Text.Json.Serialization;
using Interlinearizer.Crdt.Entities;
using SIL.Harmony.Changes;
using SIL.Harmony.Entities;

namespace Interlinearizer.Crdt.Changes;

/// <summary>
/// Changes some of an <see cref="InterlinearProject"/>'s fields. The language list is replaced
/// whole, duplicates dropped; a null list leaves none.
/// </summary>
public class PatchInterlinearProjectChange(Guid entityId)
    : EditChange<InterlinearProject>(entityId), ISelfNamedType<PatchInterlinearProjectChange>
{
    /// <summary>
    /// The patch that takes the project <paramref name="id"/> from <paramref name="before"/> to
    /// <paramref name="after"/>; null when nothing differs.
    /// </summary>
    public static PatchInterlinearProjectChange? Diff(Guid id, ProjectScope before, ProjectScope after)
    {
        var patch = new PatchInterlinearProjectChange(id)
        {
            Description = Patches.Changed(before.Description, after.Description) ? new(after.Description) : default,
            TargetProjectId = Patches.Changed(before.TargetProjectId, after.TargetProjectId) ? new(after.TargetProjectId) : default,
            Segmentation = SegmentationChanged(before.Segmentation, after.Segmentation) ? new(after.Segmentation) : default,
            AnalysisLanguages = Patches.ListChanged(before.AnalysisLanguages, after.AnalysisLanguages) ? new(after.AnalysisLanguages) : default,
        };
        return patch.IsEmpty ? null : patch;
    }

    private static bool SegmentationChanged(SegmentationDelta? before, SegmentationDelta? after)
    {
        if (before is null || after is null) return before != after;
        return Patches.ListChanged(before.RemovedVerseStarts, after.RemovedVerseStarts) ||
            Patches.ListChanged(before.AddedStarts, after.AddedStarts);
    }

    [JsonIgnore]
    public bool IsEmpty =>
        !Name.HasValue &&
        !Description.HasValue &&
        !TargetProjectId.HasValue &&
        !Segmentation.HasValue &&
        !AnalysisLanguages.HasValue;

    public PatchField<string?> Name { get; init; }
    public PatchField<string?> Description { get; init; }
    public PatchField<string?> TargetProjectId { get; init; }
    public PatchField<SegmentationDelta?> Segmentation { get; init; }
    public PatchField<List<string>?> AnalysisLanguages { get; init; }

    public override ValueTask ApplyChange(InterlinearProject entity, IChangeContext context)
    {
        entity.UpdatedAt = context.Commit.DateTime;
        if (Name.HasValue) entity.Name = Name.Value;
        if (Description.HasValue) entity.Description = Description.Value;
        if (TargetProjectId.HasValue) entity.TargetProjectId = TargetProjectId.Value;
        if (Segmentation.HasValue) entity.Segmentation = Segmentation.Value;
        if (AnalysisLanguages.HasValue) entity.AnalysisLanguages = (AnalysisLanguages.Value ?? []).Distinct().ToList();
        return ValueTask.CompletedTask;
    }
}
