/// <reference types="jest" />

import { anchorVerseClusters, classifyCluster } from '../../../converters/pt9/clusterAnchoring';
import { makePunctToken, makeSegment, makeVerseBook, makeWordToken } from '../../test-helpers';
import type { VerseAnchorResult } from '../../../converters/pt9/clusterAnchoring';
import type { Pt9ClusterDropReason } from '../../../converters/pt9/report';
import { mkCluster } from './test-helpers';
import { tokenizeBook } from '../../../parsers/papi/bookTokenizer';
import { extractBookFromUsj } from '../../../parsers/papi/usjBookExtractor';
import type { UsjDocument } from '../../../parsers/papi/usjBookExtractor';

/** How many of a verse's clusters dropped for the given reason. */
function countDrops(result: VerseAnchorResult, reason: Pt9ClusterDropReason): number {
  return result.drops.filter((drop) => drop.reason === reason).length;
}

/** A segment whose word tokens carry real offsets within the given text. */
function segmentOf(text: string, sid = 'GEN 1:1'): ReturnType<typeof makeSegment> {
  const tokens = Array.from(text.matchAll(/[^\s.,]+|[.,]/gu), (match) =>
    /[.,]/.test(match[0])
      ? makePunctToken(`${sid}:${match.index}`, match[0], match.index)
      : makeWordToken(`${sid}:${match.index}`, match[0], match.index),
  );
  return makeSegment(sid, text, tokens);
}

describe('classifyCluster', () => {
  it('classifies a single Word lexeme as a word cluster', () => {
    const classified = classifyCluster(mkCluster(0, 5, [['Word:hello', 'S1']]));
    expect(classified.kind).toBe('word');
  });

  it('classifies any stem/suffix/prefix presence as a word parse, even mixed with Word', () => {
    expect(classifyCluster(mkCluster(0, 5, [['Stem:hel'], ['Suffix:lo']])).kind).toBe('wordParse');
    expect(classifyCluster(mkCluster(0, 5, [['Word:hello'], ['Prefix:o']])).kind).toBe('wordParse');
  });

  it('classifies a single Phrase lexeme as a phrase cluster', () => {
    expect(classifyCluster(mkCluster(0, 8, [['Phrase:in the']])).kind).toBe('phrase');
  });

  it.each([
    ['a Lemma cluster', mkCluster(0, 4, [['Lemma:go']])],
    ['an empty cluster', mkCluster(0, 4, [])],
    ['a multi-Word cluster', mkCluster(0, 4, [['Word:a'], ['Word:b']])],
  ])('drops %s as lemmaOrOther', (_label, cluster) => {
    expect(classifyCluster(cluster)).toStrictEqual({
      kind: 'drop',
      cluster,
      reason: 'lemmaOrOther',
    });
  });

  it('drops a cluster containing an unparseable lexeme id', () => {
    const cluster = mkCluster(0, 4, [['Stem:ok'], ['garbage']]);
    expect(classifyCluster(cluster)).toStrictEqual({
      kind: 'drop',
      cluster,
      reason: 'unparseableLexemeId',
    });
  });

  it.each([
    ['an all-blank parse', mkCluster(0, 4, [['Stem:'], ['Suffix:']])],
    ['a parse with one blank morpheme', mkCluster(0, 4, [['Stem:'], ['Stem:giving']])],
    ['a blank-form word', mkCluster(0, 4, [['Word::2']])],
    ['a whitespace-only form', mkCluster(0, 4, [['Stem: ']])],
  ])('drops %s as blankMorphemeForm', (_label, cluster) => {
    expect(classifyCluster(cluster)).toStrictEqual({
      kind: 'drop',
      cluster,
      reason: 'blankMorphemeForm',
    });
  });

  it('drops a cluster whose lexeme carries no id', () => {
    const cluster = mkCluster(0, 4, [[undefined]]);
    expect(classifyCluster(cluster)).toStrictEqual({
      kind: 'drop',
      cluster,
      reason: 'unparseableLexemeId',
    });
  });
});

describe('anchorVerseClusters', () => {
  describe('word and parse anchoring', () => {
    it('anchors a word cluster to the token folding to its form', () => {
      const segment = segmentOf('Hello world');
      const result = anchorVerseClusters([segment], [mkCluster(5, 5, [['Word:hello', 'S1']])]);

      expect(result.groups).toHaveLength(1);
      expect(result.groups[0].token.surfaceText).toBe('Hello');
      expect(result.groups[0].word?.lexeme).toStrictEqual({
        key: { Type: 'Word', Form: 'hello' },
        senseId: 'S1',
      });
      expect(result.groups[0].parse).toBeUndefined();
      expect(result.groups[0].ambiguous).toBe(false);
      expect(result.ambiguousCount).toBe(0);
    });

    it('pairs a word and a parse cluster at the identical range onto one token', () => {
      const segment = segmentOf('hello world');
      const result = anchorVerseClusters(
        [segment],
        [mkCluster(0, 5, [['Word:hello', 'S1']]), mkCluster(0, 5, [['Stem:hel'], ['Suffix:lo']])],
      );

      expect(result.groups).toHaveLength(1);
      expect(result.groups[0].word).toBeDefined();
      expect(result.groups[0].parse?.lexemes.map((l) => l.key.Form)).toStrictEqual(['hel', 'lo']);
    });

    it('drops a parse that does not spell out the token its word cluster anchored', () => {
      const segment = segmentOf('hello world');
      const result = anchorVerseClusters(
        [segment],
        [
          mkCluster(0, 5, [['Word:hello', 'S1']]),
          mkCluster(0, 5, [['Stem:hello'], ['Suffix:ing']]),
        ],
      );

      expect(countDrops(result, 'parseFormMismatch')).toBe(1);
      expect(result.groups).toHaveLength(1);
      expect(result.groups[0].word?.lexeme.senseId).toBe('S1');
      expect(result.groups[0].parse).toBeUndefined();
    });

    it('matches a parse whose forms carry typed morph-type indicators', () => {
      const segment = segmentOf('from here');
      const result = anchorVerseClusters([segment], [mkCluster(0, 4, [['Stem:fr'], ['Stem:-om']])]);

      expect(countDrops(result, 'formMismatch')).toBe(0);
      expect(result.groups[0].token.surfaceText).toBe('from');
      expect(result.groups[0].parse?.lexemes.map((l) => l.key.Form)).toStrictEqual(['fr', '-om']);
    });

    it('matches a parse against a word whose own surface carries an indicator character', () => {
      const segment = segmentOf('twenty-one days');
      const result = anchorVerseClusters(
        [segment],
        [
          mkCluster(0, 10, [['Word:twenty-one']]),
          mkCluster(0, 10, [['Stem:twenty'], ['Stem:one']]),
        ],
      );

      expect(countDrops(result, 'formMismatch')).toBe(0);
      expect(result.groups[0].parse).toBeDefined();
    });

    it('drops a parse whose form spells a hyphen its word lacks', () => {
      const segment = segmentOf('recover now');
      const result = anchorVerseClusters([segment], [mkCluster(0, 7, [['Stem:re-cover']])]);

      expect(countDrops(result, 'formMismatch')).toBe(1);
      expect(result.groups).toHaveLength(0);
    });

    it('matches a parse whose form spells a hyphen its word carries', () => {
      const segment = segmentOf('re-cover now');
      const result = anchorVerseClusters([segment], [mkCluster(0, 8, [['Stem:re-cover']])]);

      expect(countDrops(result, 'formMismatch')).toBe(0);
      expect(result.groups[0].token.surfaceText).toBe('re-cover');
    });

    it('anchors a parse-only cluster whose suffix starts with a combining mark', () => {
      const segment = segmentOf('cafe\u0301 noir'.normalize('NFC'));
      const result = anchorVerseClusters(
        [segment],
        [mkCluster(0, 4, [['Stem:cafe'], ['Suffix:\u0301']])],
      );

      expect(countDrops(result, 'formMismatch')).toBe(0);
      expect(result.groups[0].token.surfaceText).toBe('caf\u00e9');
    });

    it('anchors a parse whose combining-mark suffix sorts before the mark its stem ends with', () => {
      const segment = segmentOf('a\u0301\u0327 noir'.normalize('NFC'));
      const result = anchorVerseClusters(
        [segment],
        [mkCluster(0, 2, [['Stem:\u00e1'], ['Suffix:\u0327']])],
      );

      expect(countDrops(result, 'formMismatch')).toBe(0);
      expect(result.groups[0].token.surfaceText).toBe('a\u0301\u0327'.normalize('NFC'));
    });

    it('keeps a paired parse whose suffix starts with a combining mark', () => {
      const segment = segmentOf('cafe\u0301 noir'.normalize('NFC'));
      const result = anchorVerseClusters(
        [segment],
        [
          mkCluster(0, 4, [['Word:caf\u00e9']]),
          mkCluster(0, 4, [['Stem:cafe'], ['Suffix:\u0301']]),
        ],
      );

      expect(countDrops(result, 'formMismatch')).toBe(0);
      expect(result.groups[0].parse?.lexemes.map((l) => l.key.Form)).toStrictEqual([
        'cafe',
        '\u0301',
      ]);
    });

    it('anchors a parse-only cluster by its concatenated forms', () => {
      const segment = segmentOf('exaucera demain');
      const result = anchorVerseClusters(
        [segment],
        [mkCluster(0, 8, [['Stem:exauc'], ['Suffix:era']])],
      );

      expect(result.groups).toHaveLength(1);
      expect(result.groups[0].token.surfaceText).toBe('exaucera');
      expect(result.groups[0].word).toBeUndefined();
    });

    it('keeps only the first of two same-kind clusters at one range', () => {
      const segment = segmentOf('hello');
      const result = anchorVerseClusters(
        [segment],
        [
          mkCluster(0, 5, [['Word:hello', 'S1']]),
          mkCluster(0, 5, [['Word:hello', 'S2']]),
          mkCluster(0, 5, [['Stem:hel'], ['Suffix:lo']]),
          mkCluster(0, 5, [['Stem:he'], ['Suffix:llo']]),
        ],
      );

      expect(countDrops(result, 'duplicateCluster')).toBe(2);
      expect(result.groups).toHaveLength(1);
      expect(result.groups[0].word?.lexeme.senseId).toBe('S1');
      expect(result.groups[0].parse?.lexemes.map((l) => l.key.Form)).toStrictEqual(['hel', 'lo']);
    });

    it('drops both facets of an unmatched pair as form mismatches', () => {
      const segment = segmentOf('nothing here');
      const result = anchorVerseClusters(
        [segment],
        [mkCluster(0, 3, [['Word:zzz']]), mkCluster(0, 3, [['Stem:zz'], ['Suffix:z']])],
      );

      expect(countDrops(result, 'formMismatch')).toBe(2);
      expect(result.groups).toHaveLength(0);
    });
  });

  describe('cursor order and disambiguation', () => {
    it('assigns clusters to same-fold tokens monotonically by range order', () => {
      const segment = segmentOf('a b a');
      const result = anchorVerseClusters(
        [segment],
        [mkCluster(0, 1, [['Word:a', 'S1']]), mkCluster(4, 1, [['Word:a', 'S2']])],
      );

      expect(result.groups.map((g) => g.token.charStart)).toStrictEqual([0, 4]);
      // The first pick sees both same-fold tokens ahead of the cursor, so it counts as ambiguous
      // even though the prior lands it correctly; the second has one candidate left.
      expect(result.groups.map((g) => g.ambiguous)).toStrictEqual([true, false]);
      expect(result.ambiguousCount).toBe(1);
    });

    it('orders same-index range groups by length', () => {
      const segment = segmentOf('ab abcd');
      const result = anchorVerseClusters(
        [segment],
        [mkCluster(0, 4, [['Word:abcd']]), mkCluster(0, 2, [['Word:ab']])],
      );

      expect(result.groups.map((g) => g.token.surfaceText)).toStrictEqual(['ab', 'abcd']);
    });

    it('anchors one of two clusters whose forms run against the text, by the position prior', () => {
      const segment = segmentOf('a b');
      const result = anchorVerseClusters(
        [segment],
        [mkCluster(0, 1, [['Word:b']]), mkCluster(4, 1, [['Word:a']])],
      );

      expect(result.groups).toHaveLength(1);
      expect(result.groups[0].token.surfaceText).toBe('a');
      expect(countDrops(result, 'formMismatch')).toBe(1);
    });

    it('keeps a footnote cluster from claiming a later token at the cost of the clusters before it', () => {
      // Offsets index `\v 27 They came to Elim,\f + \ft Or springs\f* where there were twelve
      // springs of water.` as PT9 writes it; the text layer leaves the footnote out.
      const segment = segmentOf(
        'They came to Elim, where there were twelve springs of water.',
        'EXO 15:27',
      );
      const result = anchorVerseClusters(
        [segment],
        [
          mkCluster(6, 4, [['Word:they', 'S-they']]),
          mkCluster(11, 4, [['Word:came', 'S-came']]),
          mkCluster(16, 2, [['Word:to', 'S-to']]),
          mkCluster(19, 4, [['Word:elim', 'S-elim']]),
          mkCluster(36, 7, [['Word:springs', 'S-note']]),
          mkCluster(47, 5, [['Word:where', 'S-where']]),
          mkCluster(53, 5, [['Word:there', 'S-there']]),
          mkCluster(59, 4, [['Word:were', 'S-were']]),
          mkCluster(64, 6, [['Word:twelve', 'S-twelve']]),
          mkCluster(71, 7, [['Word:springs', 'S-springs']]),
          mkCluster(79, 2, [['Word:of', 'S-of']]),
          mkCluster(82, 5, [['Word:water', 'S-water']]),
        ],
      );

      expect(result.groups.map((g) => g.word?.lexeme.senseId)).toStrictEqual([
        'S-they',
        'S-came',
        'S-to',
        'S-elim',
        'S-where',
        'S-there',
        'S-were',
        'S-twelve',
        'S-springs',
        'S-of',
        'S-water',
      ]);
      expect(countDrops(result, 'formMismatch')).toBe(1);
    });

    it('disambiguates repeated surface forms by the proportional-position prior', () => {
      const segment = segmentOf('a b a');
      const result = anchorVerseClusters([segment], [mkCluster(80, 1, [['Word:a', 'S1']])]);

      expect(result.groups).toHaveLength(1);
      expect(result.groups[0].token.charStart).toBe(4);
      expect(result.groups[0].ambiguous).toBe(true);
      expect(result.ambiguousCount).toBe(1);
    });

    it('places a repeated form analyzed only early in the verse on its early occurrence', () => {
      const segment = segmentOf('the cat saw the dog');
      const result = anchorVerseClusters([segment], [mkCluster(5, 3, [['Word:the']])]);

      expect(result.groups[0].token.charStart).toBe(0);
    });

    it('places a late range PT9 kept from a since-lengthened verse on the late occurrence', () => {
      // PT9 saved "\v 1 the cat the", putting the last "the" at 13.
      const segment = segmentOf('the very very very very cat the');
      const result = anchorVerseClusters([segment], [mkCluster(13, 3, [['Word:the']])]);

      expect(result.groups[0].token.charStart).toBe(28);
    });

    it('counts an unparseable and a lemma cluster under their own drop reasons', () => {
      const segment = segmentOf('went');
      const result = anchorVerseClusters(
        [segment],
        [mkCluster(0, 4, [['Lemma:go']]), mkCluster(0, 4, [['nonsense']])],
      );

      expect(countDrops(result, 'lemmaOrOther')).toBe(1);
      expect(countDrops(result, 'unparseableLexemeId')).toBe(1);
    });
  });

  describe('phrase anchoring', () => {
    it('anchors a phrase to the consecutive word tokens folding to its words', () => {
      const segment = segmentOf('Look in the book');
      const result = anchorVerseClusters([segment], [mkCluster(5, 6, [['Phrase:in the', 'S1']])]);

      expect(result.phrases).toHaveLength(1);
      expect(result.phrases[0].tokens.map((t) => t.surfaceText)).toStrictEqual(['in', 'the']);
      expect(result.phrases[0].lexeme.senseId).toBe('S1');
      expect(result.phrases[0].ambiguous).toBe(false);
    });

    it('matches phrase words across intervening punctuation tokens', () => {
      const segment = segmentOf('in, the book');
      const result = anchorVerseClusters([segment], [mkCluster(0, 6, [['Phrase:in the']])]);

      expect(result.phrases).toHaveLength(1);
      expect(result.phrases[0].tokens.map((t) => t.surfaceText)).toStrictEqual(['in', 'the']);
    });

    it('drops an unmatched phrase as a form mismatch', () => {
      const segment = segmentOf('in the book');
      const result = anchorVerseClusters([segment], [mkCluster(0, 6, [['Phrase:on the']])]);

      expect(result.phrases).toHaveLength(0);
      expect(countDrops(result, 'formMismatch')).toBe(1);
    });

    it('counts a phrase with a blank form as blankMorphemeForm', () => {
      const segment = segmentOf('in the book');
      const result = anchorVerseClusters([segment], [mkCluster(0, 1, [['Phrase: ']])]);

      expect(countDrops(result, 'blankMorphemeForm')).toBe(1);
    });

    it('assigns repeated phrase windows monotonically by range order', () => {
      const segment = segmentOf('in the x in the');
      const result = anchorVerseClusters(
        [segment],
        [mkCluster(0, 6, [['Phrase:in the']]), mkCluster(20, 6, [['Phrase:in the']])],
      );

      expect(result.phrases.map((p) => p.tokens[0].charStart)).toStrictEqual([0, 9]);
      // The first pick sees both windows, so it counts as ambiguous even though the prior lands
      // it correctly; the second has one window left past the cursor.
      expect(result.phrases.map((p) => p.ambiguous)).toStrictEqual([true, false]);
      expect(result.ambiguousCount).toBe(1);
    });

    it('keeps a footnote phrase from claiming a later run at the cost of the phrases before it', () => {
      // Offsets index `\v 27 They came to Elim,\f + \ft Or palm trees\f* where there were twelve
      // springs of water, and seventy palm trees.` as PT9 writes it; the text layer leaves the
      // footnote out.
      const segment = segmentOf(
        'They came to Elim, where there were twelve springs of water, and seventy palm trees.',
        'EXO 15:27',
      );
      const result = anchorVerseClusters(
        [segment],
        [
          mkCluster(36, 10, [['Phrase:palm trees']]),
          mkCluster(67, 14, [['Phrase:twelve springs']]),
          mkCluster(104, 10, [['Phrase:palm trees']]),
        ],
      );

      expect(result.phrases.map((p) => p.tokens.map((t) => t.surfaceText).join(' '))).toStrictEqual(
        ['twelve springs', 'palm trees'],
      );
      expect(countDrops(result, 'formMismatch')).toBe(1);
    });

    it('disambiguates a repeated phrase window by the proportional-position prior', () => {
      const segment = segmentOf('in the x in the');
      const result = anchorVerseClusters([segment], [mkCluster(90, 6, [['Phrase:in the']])]);

      expect(result.phrases).toHaveLength(1);
      expect(result.phrases[0].tokens[0].charStart).toBe(9);
      expect(result.phrases[0].ambiguous).toBe(true);
    });
  });

  it('carries the Excluded flag on word, parse, and phrase anchors', () => {
    const segment = segmentOf('hello in the');
    const result = anchorVerseClusters(
      [segment],
      [
        mkCluster(0, 5, [['Word:hello']], true),
        mkCluster(0, 5, [['Stem:hel'], ['Suffix:lo']], true),
        mkCluster(6, 6, [['Phrase:in the']], true),
      ],
    );

    expect(result.groups[0].word?.excluded).toBe(true);
    expect(result.groups[0].parse?.excluded).toBe(true);
    expect(result.phrases[0].excluded).toBe(true);
  });

  it('returns empty results for a verse with no clusters', () => {
    const segment = segmentOf('hello');
    expect(anchorVerseClusters([segment], [])).toStrictEqual({
      groups: [],
      phrases: [],
      drops: [],
      ambiguousCount: 0,
    });
  });

  describe('headings', () => {
    const verseText =
      'And Laban said to him, Surely thou art my bone and my flesh. And he abode with him the space of a month.';
    const headingText = 'Jacob Marries Leah and Rachel';
    /** Where PT9's range indexes place the heading: behind the verse's marker and its own. */
    const headingIndex = '\\v 14 '.length + verseText.length + '\n\\s '.length;

    /** GEN 29:14 and the heading filed under it, as the book tokenizes them. */
    function verseWithHeading() {
      return makeVerseBook([
        { sid: 'GEN 29:14', text: verseText },
        { heading: 's', verseId: 'GEN 29:14', text: headingText },
      ]).segments;
    }

    it('anchors the clusters of a verse and its heading, a form the two share included', () => {
      const result = anchorVerseClusters(verseWithHeading(), [
        mkCluster(6, 3, [['Word:and']]),
        mkCluster(6 + 4, 5, [['Word:laban']]),
        mkCluster(6 + 47, 3, [['Word:and']]),
        mkCluster(headingIndex, 5, [['Word:jacob']]),
        mkCluster(headingIndex + 19, 3, [['Word:and']]),
      ]);

      expect(result.groups.map((g) => g.token.ref)).toEqual([
        'GEN 29:14:0',
        'GEN 29:14:4',
        'GEN 29:14:47',
        'GEN 29:14/s:0',
        'GEN 29:14/s:19',
      ]);
      expect(countDrops(result, 'formMismatch')).toBe(0);
    });

    it('places a form repeated in the verse and the heading by where the cluster falls', () => {
      const result = anchorVerseClusters(verseWithHeading(), [
        mkCluster(headingIndex + 19, 3, [['Word:and']]),
      ]);

      expect(result.groups[0].token.ref).toBe('GEN 29:14/s:19');
      expect(result.groups[0].ambiguous).toBe(true);
    });

    it('places a repeated verse form by its position in the verse and headings together', () => {
      const text = 'the cat saw the dog';
      const longHeading = 'A heading long enough to outweigh the verse it follows';
      const { segments } = makeVerseBook([
        { sid: 'GEN 1:1', text },
        { heading: 's', verseId: 'GEN 1:1', text: longHeading },
      ]);
      const lastHeadingWord =
        '\\v 1 '.length + text.length + '\n\\s '.length + longHeading.indexOf('follows');

      const result = anchorVerseClusters(segments, [
        mkCluster(5 + 12, 3, [['Word:the']]),
        mkCluster(lastHeadingWord, 7, [['Word:follows']]),
      ]);

      expect(result.groups[0].token.ref).toBe('GEN 1:1:12');
    });

    it('keeps a verse form analyzed alone on the verse rather than the same form in its heading', () => {
      const { segments } = makeVerseBook([
        { sid: 'GEN 1:1', text: 'the' },
        { heading: 's1', verseId: 'GEN 1:1', text: 'the' },
      ]);

      const result = anchorVerseClusters(segments, [mkCluster(5, 3, [['Word:the']])]);

      expect(result.groups[0].token.ref).toBe('GEN 1:1:0');
    });

    it('interleaves a mid-verse heading with the verse text around it', () => {
      const { segments } = makeVerseBook([
        { sid: 'PSA 1:1', text: 'blessed is the man' },
        { heading: 's1', verseId: 'PSA 1:1', text: 'Interlude', charIndex: 18 },
        { sid: 'PSA 1:1', text: 'who walks', charOffset: 19 },
      ]);

      const result = anchorVerseClusters(segments, [
        mkCluster(5, 7, [['Word:blessed']]),
        mkCluster(28, 9, [['Word:interlude']]),
        mkCluster(38, 3, [['Word:who']]),
      ]);

      expect(result.groups.map((g) => g.token.ref)).toEqual([
        'PSA 1:1:0',
        'PSA 1:1/s1:0',
        'PSA 1:1:19',
      ]);
    });

    it('anchors clusters filed under a verse 0 that holds only headings', () => {
      const segments = makeVerseBook([
        { heading: 's1', verseId: 'GEN 1:0', text: 'The Creation' },
        { sid: 'GEN 1:1', text: 'In the beginning.' },
      ]).segments.filter((segment) => segment.heading);

      const result = anchorVerseClusters(segments, [
        mkCluster('\\c 1 \\s1 The '.length, 8, [['Word:creation']]),
      ]);

      expect(result.groups[0].token.ref).toBe('GEN 1:0/s1:4');
    });

    describe('under a verse 0 superscription', () => {
      /**
       * The string PT9 indexes PSA 3:0 against: the superscription behind the chapter's marker,
       * then its heading.
       */
      const pt9Verse = '\\c 3 A psalm by David.\n\\s1 David';

      /** PSA 3:0 and a heading filed under it that repeats the superscription's last word. */
      function superscriptionWithHeading() {
        return makeVerseBook([
          { sid: 'PSA 3:0', text: 'A psalm by David.' },
          { heading: 's1', verseId: 'PSA 3:0', text: 'David' },
        ]).segments;
      }

      it('anchors a heading cluster onto the heading', () => {
        const result = anchorVerseClusters(superscriptionWithHeading(), [
          mkCluster(pt9Verse.lastIndexOf('David'), 5, [['Word:david']]),
        ]);

        expect(result.groups[0].token.ref).toBe('PSA 3:0/s1:0');
      });

      it('places a superscription cluster by its index behind the chapter marker', () => {
        const result = anchorVerseClusters(superscriptionWithHeading(), [
          mkCluster(pt9Verse.indexOf('David'), 5, [['Word:david']]),
        ]);

        expect(result.groups[0].token.ref).toBe('PSA 3:0:11');
      });
    });

    it('does not anchor a phrase across the edge of a heading', () => {
      const result = anchorVerseClusters(verseWithHeading(), [
        mkCluster(6 + verseText.indexOf('month'), 15, [['Phrase:month Jacob']]),
      ]);

      expect(result.phrases).toEqual([]);
      expect(countDrops(result, 'formMismatch')).toBe(1);
    });
  });

  describe('front matter and the introduction', () => {
    /**
     * Builds the book that `pt9Verse` opens, through chapter 1's opening, and returns what of it
     * PT9 files under GEN 1:0. `pt9Verse` is the string PT9 indexes chapter 1's verse 0 against.
     */
    function filedUnder10(pt9Verse: string) {
      const [, idText, rest] = /^\\id GEN ?([^\\]*?) ?(\\.*)?$/.exec(pt9Verse) ?? [];
      const paragraphs = Array.from((rest ?? '').matchAll(/\\(\S+) ?([^\\]*?)(?= \\|$)/g));
      const content: UsjDocument['content'] = [
        { type: 'book', code: 'GEN', content: idText ? [idText] : [] },
      ];
      paragraphs.forEach(([, marker, text]) => {
        if (marker === 'c') content.push({ type: 'chapter', number: text, sid: `GEN ${text}` });
        else content.push({ type: 'para', marker, content: [text] });
      });
      const book = tokenizeBook(extractBookFromUsj({ content }, 'en'));
      return {
        segments: book.segments.filter((segment) => segment.heading?.verseId === 'GEN 1:0'),
        frontMatter: book.frontMatter ?? [],
      };
    }

    const pt9Verse =
      '\\id GEN the creation \\rem draft \\ip the story of the creation \\c 1 \\s1 The Creation';
    const introAt = (text: string) => pt9Verse.indexOf(text, pt9Verse.indexOf('\\ip'));

    it('anchors clusters to the introduction and the chapter heading, apart from the front matter that shares their forms', () => {
      const { segments, frontMatter } = filedUnder10(pt9Verse);

      const result = anchorVerseClusters(
        segments,
        [
          mkCluster(pt9Verse.indexOf('the creation'), 3, [['Word:the', 'id']]),
          mkCluster(pt9Verse.indexOf('creation'), 8, [['Word:creation', 'id']]),
          mkCluster(introAt('the story'), 3, [['Word:the', 'intro']]),
          mkCluster(introAt('creation'), 8, [['Word:creation', 'intro']]),
          mkCluster(pt9Verse.indexOf('The Creation'), 3, [['Word:the', 'heading']]),
          mkCluster(pt9Verse.indexOf('Creation'), 8, [['Word:creation', 'heading']]),
        ],
        frontMatter,
      );

      expect(result.groups.map((g) => [g.token.ref, g.word?.lexeme.senseId])).toEqual([
        ['GEN 1:0/ip:0', 'intro'],
        ['GEN 1:0/ip:17', 'intro'],
        ['GEN 1:0/s1:0', 'heading'],
        ['GEN 1:0/s1:4', 'heading'],
      ]);
      expect(countDrops(result, 'frontMatter')).toBe(2);
      expect(countDrops(result, 'formMismatch')).toBe(0);
    });

    it('anchors a phrase in the introduction', () => {
      const { segments, frontMatter } = filedUnder10(pt9Verse);

      const result = anchorVerseClusters(
        segments,
        [mkCluster(introAt('the story'), 9, [['Phrase:the story']])],
        frontMatter,
      );

      expect(result.phrases.map((p) => p.tokens.map((t) => t.ref))).toEqual([
        ['GEN 1:0/ip:0', 'GEN 1:0/ip:4'],
      ]);
      expect(result.drops).toEqual([]);
    });

    it('counts a phrase over the front matter as a front-matter drop', () => {
      const { segments, frontMatter } = filedUnder10(pt9Verse);

      const result = anchorVerseClusters(
        segments,
        [mkCluster(pt9Verse.indexOf('the creation'), 12, [['Phrase:the creation']])],
        frontMatter,
      );

      expect(result.phrases).toEqual([]);
      expect(countDrops(result, 'frontMatter')).toBe(1);
    });

    it('accounts for front matter filed alone, with no introduction or chapter opening', () => {
      const { frontMatter } = filedUnder10(pt9Verse);

      const result = anchorVerseClusters(
        [],
        [mkCluster(introAt('creation'), 8, [['Word:creation']])],
        frontMatter,
      );

      expect(result.groups).toEqual([]);
      expect(countDrops(result, 'frontMatter')).toBe(1);
    });

    it('keeps a lone title cluster off a later remark of the same form', () => {
      const oakVerse = '\\id GEN \\mt1 Oak \\rem Oak \\c 1 \\s1 Opening';
      const { segments, frontMatter } = filedUnder10(oakVerse);

      const result = anchorVerseClusters(
        segments,
        [mkCluster(oakVerse.indexOf('Oak'), 3, [['Word:oak']])],
        frontMatter,
      );

      expect(result.groups.map((g) => g.token.ref)).toEqual(['GEN 1:0/mt1:0']);
      expect(result.drops).toEqual([]);
    });

    it('anchors a lone cluster on a repeated word of the introduction to the occurrence it covers', () => {
      const hadVerse =
        '\\id GEN \\ip She had had enough time to finish the rest. \\c 1 \\s1 Opening';
      const { segments, frontMatter } = filedUnder10(hadVerse);

      const result = anchorVerseClusters(
        segments,
        [mkCluster(hadVerse.indexOf('had enough'), 3, [['Word:had']])],
        frontMatter,
      );

      expect(result.groups.map((g) => g.token.ref)).toEqual(['GEN 1:0/ip:8']);
    });
  });
});
