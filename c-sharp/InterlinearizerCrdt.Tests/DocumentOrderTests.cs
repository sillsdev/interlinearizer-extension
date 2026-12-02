using TUnit.Assertions.Enums;

namespace Interlinearizer.Crdt.Tests;

public class DocumentOrderTests
{
    private const int PlaceCount = 12;

    [Test]
    public async Task OrdersBooksCanonicallyThenChapterVerseAndOffset()
    {
        var refs = DocumentOrder.FirstVerses(["EXO 1:1:0", "GEN 2:1:0", "GEN 1:10:0", "GEN 1:2:5", "GEN 1:2:0"], PlaceCount);

        await Assert.That(refs).IsEquivalentTo(["GEN 1:2:0", "GEN 1:2:5", "GEN 1:10:0", "GEN 2:1:0", "EXO 1:1:0"], CollectionOrdering.Matching);
    }

    [Test]
    public async Task PutsAHeadingsTokensAfterAllOfItsVersesText()
    {
        var refs = DocumentOrder.FirstVerses(["GEN 1:1/s1-0:0", "GEN 1:1:40", "GEN 1:2:0"], PlaceCount);

        await Assert.That(refs).IsEquivalentTo(["GEN 1:1:40", "GEN 1:1/s1-0:0", "GEN 1:2:0"], CollectionOrdering.Matching);
    }

    [Test]
    public async Task OrdersAVerseRangeByItsFirstVerse()
    {
        var refs = DocumentOrder.FirstVerses(["GEN 1:3:0", "GEN 1:2-4:0"], PlaceCount);

        await Assert.That(refs).IsEquivalentTo(["GEN 1:2-4:0", "GEN 1:3:0"], CollectionOrdering.Matching);
    }

    [Test]
    [Arguments("LUK 3\u200F:4:0")]
    [Arguments("LUK 3:\u200F4:0")]
    public async Task OrdersARefWithARightToLeftMarkByItsNumbers(string marked)
    {
        var refs = DocumentOrder.FirstVerses(["LUK 3:5:0", marked, "LUK 3:3:0"], PlaceCount);

        await Assert.That(refs).IsEquivalentTo(["LUK 3:3:0", marked, "LUK 3:5:0"], CollectionOrdering.Matching);
    }

    [Test]
    public async Task OrdersRefsAtOneOffsetOfSuffixedVersesByRef()
    {
        var refs = DocumentOrder.FirstVerses(["GEN 1:1b:0", "GEN 1:1a:0"], PlaceCount);

        await Assert.That(refs).IsEquivalentTo(["GEN 1:1a:0", "GEN 1:1b:0"], CollectionOrdering.Matching);
    }

    [Test]
    public async Task ListsWholeVersesUntilTheyHoldThePlaceCount()
    {
        var firstVerse = Enumerable.Range(0, PlaceCount - 1).Select(i => $"GEN 1:1:{i * 4}").ToList();
        var secondVerse = new[] { "GEN 1:2:0", "GEN 1:2:4", "GEN 1:2:8" };

        var refs = DocumentOrder.FirstVerses([.. secondVerse, .. firstVerse, "GEN 1:3:0"], PlaceCount);

        await Assert.That(refs).IsEquivalentTo([.. firstVerse, .. secondVerse], CollectionOrdering.Matching);
    }
}
