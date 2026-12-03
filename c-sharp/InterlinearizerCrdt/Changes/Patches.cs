namespace Interlinearizer.Crdt.Changes;

/// <summary>The comparisons a patch is built from.</summary>
internal static class Patches
{
    public static bool Changed<T>(T before, T after) => !EqualityComparer<T>.Default.Equals(before, after);

    /// <summary>Lists differ unless they hold equal items in the same order; two nulls are equal.</summary>
    public static bool ListChanged<T>(IReadOnlyList<T>? before, IReadOnlyList<T>? after)
    {
        if (ReferenceEquals(before, after)) return false;
        if (before is null || after is null) return true;
        return !before.SequenceEqual(after);
    }
}
