import type { ReadonlySegment, ReadonlyToken } from 'interlinearizer';
import type { PoolBuckets, SegmentPage } from '../types/segment-pages';

/**
 * A word token as `[charStart, charEnd]`, or punctuation as `[charStart, charEnd, PUNCTUATION]`.
 * Its ref is its segment's id and `charStart`, its text is the baseline's text between the offsets,
 * and its writing system is the one its segment's tokens share.
 */
type TokenRow = readonly number[];

/** A segment's tokens as they cross PAPI: each as a {@link TokenRow}, or whole when no row fits it. */
type WireTokens = Readonly<{ writingSystem: string; rows: readonly (TokenRow | ReadonlyToken)[] }>;

const TOKEN_KEYS = ['ref', 'surfaceText', 'writingSystem', 'type', 'charStart', 'charEnd'];

const PUNCTUATION = 1;

function rowOf(segment: ReadonlySegment, token: ReadonlyToken, writingSystem: string) {
  const { ref, surfaceText, type, charStart, charEnd } = token;
  if (
    Object.keys(token).length !== TOKEN_KEYS.length ||
    !TOKEN_KEYS.every((key) => key in token) ||
    ref !== `${segment.id}:${charStart}` ||
    surfaceText !== segment.baselineText.slice(charStart, charEnd) ||
    token.writingSystem !== writingSystem
  )
    return undefined;
  return type === 'word' ? [charStart, charEnd] : [charStart, charEnd, PUNCTUATION];
}

function encodeTokens(segment: ReadonlySegment): WireTokens {
  const writingSystem = segment.tokens[0]?.writingSystem ?? '';
  return {
    writingSystem,
    rows: segment.tokens.map((token) => rowOf(segment, token, writingSystem) ?? token),
  };
}

function isTokenRow(row: TokenRow | ReadonlyToken): row is TokenRow {
  return Array.isArray(row);
}

function decodeTokens(id: string, baselineText: string, { writingSystem, rows }: WireTokens) {
  return rows.map((row) => {
    if (!isTokenRow(row)) return row;
    const [charStart, charEnd, kind] = row;
    return {
      ref: `${id}:${charStart}`,
      surfaceText: baselineText.slice(charStart, charEnd),
      writingSystem,
      type: kind === PUNCTUATION ? 'punctuation' : 'word',
      charStart,
      charEnd,
    };
  });
}

/** `stamp` as epoch milliseconds, or `undefined` when they would not give it back exactly. */
function millisecondsOf(stamp: string): number | undefined {
  const ms = Date.parse(stamp);
  return !Number.isNaN(ms) && new Date(ms).toISOString() === stamp ? ms : undefined;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

const ZERO = '0'.charCodeAt(0);
const NINE = '9'.charCodeAt(0);
const LOWER_A = 'a'.charCodeAt(0);
const DASH = '-'.charCodeAt(0);
const HEX = 16;

/**
 * A lowercase UUID in 22 characters: each group of 3 hex digits as 2 {@link DIGITS}, the last group
 * padded with a trailing `0`.
 */
function packUuid(uuid: string): string {
  let packed = '';
  let value = 0;
  let digits = 0;
  for (let at = 0; at < uuid.length; at += 1) {
    const code = uuid.charCodeAt(at);
    if (code !== DASH) {
      value = value * HEX + (code <= NINE ? code - ZERO : code - LOWER_A + 10);
      digits += 1;
      if (digits === 3) {
        packed += DIGITS[Math.floor(value / DIGITS.length)] + DIGITS[value % DIGITS.length];
        value = 0;
        digits = 0;
      }
    }
  }
  value *= HEX;
  return packed + DIGITS[Math.floor(value / DIGITS.length)] + DIGITS[value % DIGITS.length];
}

/** The value of each digit of a packed UUID, by its character code. */
const DIGIT_VALUES = [...DIGITS].reduce<number[]>((values, digit, value) => {
  values[digit.charCodeAt(0)] = value;
  return values;
}, []);

/** Each triple of hex digits, indexed by the value it spells. */
const HEX_TRIPLES = Array.from({ length: DIGITS.length ** 2 }, (_unused, value) =>
  value.toString(16).padStart(3, '0'),
);

function unpackUuid(packed: string): string {
  let hex = '';
  for (let at = 0; at < packed.length; at += 2)
    hex +=
      HEX_TRIPLES[
        DIGIT_VALUES[packed.charCodeAt(at)] * DIGITS.length +
          DIGIT_VALUES[packed.charCodeAt(at + 1)]
      ];
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/** The keys whose UUIDs a table packs, when every record holding the key holds a UUID there. */
const PACKABLE = ['id', 'analysisId'];

/**
 * The keys whose objects a table spreads into one column per key of the object, such as
 * `token.tokenRef`.
 */
const SPREAD = new Set(['token', 'gloss']);

function isSpreadable(key: string, value: unknown): value is Record<string, unknown> {
  return (
    SPREAD.has(key) &&
    value instanceof Object &&
    !Array.isArray(value) &&
    Object.keys(value).length > 0
  );
}

/** The tokens of a page in order, for a table to name by their place among them. */
type PageTokens = Readonly<{
  refs: readonly string[];
  surfaces: readonly string[];
  placeOf: ReadonlyMap<string, number>;
}>;

function pageTokensOf(segments: readonly ReadonlySegment[]): PageTokens {
  const tokens = segments.flatMap((segment) => segment.tokens);
  return {
    refs: tokens.map(({ ref }) => ref),
    surfaces: tokens.map(({ surfaceText }) => surfaceText),
    placeOf: new Map(tokens.map(({ ref }, place) => [ref, place])),
  };
}

/**
 * Records as rows that share key lists. Each row starts with the index of its record's keys in
 * `keys`, then holds the record's values in that order. An object under a key that {@link SPREAD}
 * names takes one column per key of its own. Some values are written shorter where the record's own
 * value is a string:
 *
 * - Under each key that `packed` names, every UUID is packed.
 * - A `createdAt` that names an exact millisecond is how many milliseconds it follows `base`; an
 *   `updatedAt` is then how many it follows `createdAt`.
 * - A `status` is its index in `statuses`.
 * - A link's `token.tokenRef` on the page is its token's place among the page's tokens, and its
 *   `token.surfaceText` is `0` when it is that token's text.
 * - An `analysisId` of a payload on the page is the payload's place among the page's payloads of its
 *   kind.
 */
type WireTable = Readonly<{
  keys: readonly (readonly string[])[];
  packed: readonly string[];
  base: number;
  statuses: readonly string[];
  rows: readonly unknown[][];
}>;

/** The stamps of a record that a table holds, each `''` where the record has no such string. */
function stampsOf(record: object): { createdAt: string; updatedAt: string } {
  const createdAt = Reflect.get(record, 'createdAt');
  const updatedAt = Reflect.get(record, 'updatedAt');
  return {
    createdAt: typeof createdAt === 'string' ? createdAt : '',
    updatedAt: typeof updatedAt === 'string' ? updatedAt : '',
  };
}

/** The ids of a table's records in order, for another table to name by their place among them. */
type Places = Readonly<{ ids: readonly string[]; placeOf: ReadonlyMap<string, number> }>;

function placesOf(ids: readonly string[]): Places {
  return { ids, placeOf: new Map(ids.map((id, place) => [id, place])) };
}

function idsOf(records: readonly Readonly<Record<string, unknown>>[]): string[] {
  return records.map(({ id }) => String(id));
}

const NO_PLACES: Places = { ids: [], placeOf: new Map() };

function encodeTable(
  records: readonly object[],
  tokens: PageTokens,
  payloads: Places = NO_PLACES,
): WireTable {
  const packed = PACKABLE.filter((key) =>
    records.every((record) => !(key in record) || isUuid(Reflect.get(record, key))),
  );
  const packsId = packed.includes('id');
  const packsAnalysisId = packed.includes('analysisId');
  const created = records.map((record) => millisecondsOf(stampsOf(record).createdAt));
  const base = created.reduce<number>((least, ms) => Math.min(least, ms ?? least), Infinity);
  const statuses = new Map<string, number>();
  const keys: string[][] = [];
  const shapes = new Map<string, number>();
  const rows = records.map((record, at) => {
    const createdMs = created[at];
    const { createdAt, updatedAt } = stampsOf(record);
    let updatedMs: number | undefined;
    if (createdMs !== undefined)
      updatedMs = updatedAt === createdAt ? createdMs : millisecondsOf(updatedAt);
    const token = Reflect.get(record, 'token');
    const place =
      token instanceof Object && typeof token.tokenRef === 'string'
        ? tokens.placeOf.get(token.tokenRef)
        : undefined;
    const encode = (key: string, value: unknown): unknown => {
      switch (key) {
        case 'id':
          return packsId ? packUuid(String(value)) : value;
        case 'analysisId': {
          const payloadPlace = payloads.placeOf.get(String(value));
          if (payloadPlace !== undefined) return payloadPlace;
          return packsAnalysisId ? packUuid(String(value)) : value;
        }
        case 'createdAt':
          return createdMs === undefined ? value : createdMs - base;
        case 'updatedAt':
          return createdMs === undefined || updatedMs === undefined ? value : updatedMs - createdMs;
        case 'status': {
          const status = String(value);
          if (!statuses.has(status)) statuses.set(status, statuses.size);
          return statuses.get(status);
        }
        case 'token.tokenRef':
          return place ?? value;
        case 'token.surfaceText':
          return place !== undefined && value === tokens.surfaces[place] ? 0 : value;
        default:
          return value;
      }
    };
    const recordKeys: string[] = [];
    const row: unknown[] = [0];
    Object.keys(record).forEach((key) => {
      const value = Reflect.get(record, key);
      if (isSpreadable(key, value))
        Object.keys(value).forEach((inner) => {
          const spreadKey = `${key}.${inner}`;
          recordKeys.push(spreadKey);
          row.push(encode(spreadKey, value[inner]));
        });
      else {
        recordKeys.push(key);
        row.push(encode(key, value));
      }
    });
    const shape = recordKeys.join('\u0000');
    let index = shapes.get(shape);
    if (index === undefined) {
      index = keys.length;
      keys.push(recordKeys);
      shapes.set(shape, index);
    }
    row[0] = index;
    return row;
  });
  return {
    keys,
    packed,
    base: Number.isFinite(base) ? base : 0,
    statuses: [...statuses.keys()],
    rows,
  };
}

/** How a column of a shape is read back: under `key`, or under `inner` of the object at `key`. */
type Column = Readonly<{ key: string; inner?: string; packed: boolean }>;

function columnsOf(shape: readonly string[], packed: readonly string[]): Column[] {
  return shape.map((key) => {
    const dot = key.indexOf('.');
    return dot < 0
      ? { key, packed: packed.includes(key) }
      : { key: key.slice(0, dot), inner: key.slice(dot + 1), packed: false };
  });
}

function decodeTable(
  { keys, packed, base, statuses, rows }: WireTable,
  tokens: PageTokens,
  payloads: Places = NO_PLACES,
): Record<string, unknown>[] {
  const shapes = keys.map((shape) => columnsOf(shape, packed));
  return rows.map((row) => {
    const record: Record<string, unknown> = {};
    const columns = shapes[Number(row[0])];
    for (let at = 0; at < columns.length; at += 1) {
      const { key, inner, packed: isPacked } = columns[at];
      const value = row[at + 1];
      if (inner !== undefined) {
        const spread = record[key];
        if (isSpreadable(key, spread)) spread[inner] = value;
        else record[key] = { [inner]: value };
      } else if (key === 'analysisId' && typeof value === 'number')
        record[key] = payloads.ids[value];
      else record[key] = isPacked ? unpackUuid(String(value)) : value;
    }
    const { createdAt, updatedAt, status, token } = record;
    if (typeof createdAt === 'number') {
      record.createdAt = new Date(base + createdAt).toISOString();
      if (typeof updatedAt === 'number')
        record.updatedAt =
          updatedAt === 0 ? record.createdAt : new Date(base + createdAt + updatedAt).toISOString();
    }
    if (typeof status === 'number') record.status = statuses[status];
    if (isSpreadable('token', token) && typeof token.tokenRef === 'number') {
      const place = token.tokenRef;
      token.tokenRef = tokens.refs[place];
      if (token.surfaceText === 0) token.surfaceText = tokens.surfaces[place];
    }
    return record;
  });
}

/**
 * Each pool bucket as its payload ids and approval counts in turn. An id of a payload on the page
 * is the payload's place among the page's token payloads; the others are packed when `packed` says
 * that every one is a UUID.
 */
type WireBuckets = Readonly<{
  packed: boolean;
  buckets: Readonly<Record<string, readonly (string | number)[]>>;
}>;

function encodeBuckets(buckets: PoolBuckets, payloads: Places): WireBuckets {
  const packed = Object.values(buckets)
    .flat()
    .every(({ analysisId }) => payloads.placeOf.has(analysisId) || isUuid(analysisId));
  const idOf = (analysisId: string) => {
    const place = payloads.placeOf.get(analysisId);
    if (place !== undefined) return place;
    return packed ? packUuid(analysisId) : analysisId;
  };
  return {
    packed,
    buckets: Object.fromEntries(
      Object.entries(buckets).map(([form, bucket]) => [
        form,
        bucket.flatMap(({ analysisId, frequency }) => [idOf(analysisId), frequency]),
      ]),
    ),
  };
}

function decodeBuckets({ packed, buckets }: WireBuckets, payloads: Places): PoolBuckets {
  const idOf = (id: string | number) => {
    if (typeof id === 'number') return payloads.ids[id];
    return packed ? unpackUuid(id) : id;
  };
  return Object.fromEntries(
    Object.entries(buckets).map(([form, flat]) => [
      form,
      Array.from({ length: flat.length / 2 }, (_unused, at) => ({
        analysisId: idOf(flat[2 * at]),
        frequency: Number(flat[2 * at + 1]),
      })),
    ]),
  );
}

/** Writes a segment page as a compact JSON string for PAPI. {@link decodeSegmentPage} reads it back. */
export function encodeSegmentPage({
  segments,
  analysis,
  ...page
}: SegmentPage<ReadonlySegment>): string {
  const tokens = pageTokensOf(segments);
  const tokenPayloads = placesOf(analysis?.tokenAnalyses.map(({ id }) => id) ?? []);
  return JSON.stringify({
    ...page,
    segments: segments.map((segment) => ({ ...segment, tokens: encodeTokens(segment) })),
    ...(analysis && {
      analysis: {
        ...analysis,
        tokenAnalysisLinks: encodeTable(analysis.tokenAnalysisLinks, tokens, tokenPayloads),
        phraseAnalysisLinks: encodeTable(
          analysis.phraseAnalysisLinks,
          tokens,
          placesOf(analysis.phraseAnalyses.map(({ id }) => id)),
        ),
        segmentAnalysisLinks: encodeTable(
          analysis.segmentAnalysisLinks,
          tokens,
          placesOf(analysis.segmentAnalyses.map(({ id }) => id)),
        ),
        tokenAnalyses: encodeTable(
          analysis.tokenAnalyses.map((payload) =>
            payload.morphemes ? { ...payload, morphemes: payload.morphemes.length } : payload,
          ),
          tokens,
        ),
        phraseAnalyses: encodeTable(analysis.phraseAnalyses, tokens),
        segmentAnalyses: encodeTable(analysis.segmentAnalyses, tokens),
        poolBuckets: encodeBuckets(analysis.poolBuckets, tokenPayloads),
        morphemes: encodeTable(
          analysis.tokenAnalyses.flatMap(({ morphemes }) => morphemes ?? []),
          tokens,
        ),
      },
    }),
  });
}

/** Reads a segment page that {@link encodeSegmentPage} wrote. */
export function decodeSegmentPage(json: string): SegmentPage {
  const { segments: wireSegments, analysis: wireAnalysis, ...page } = JSON.parse(json);
  const segments = wireSegments.map((segment: ReadonlySegment & { tokens: WireTokens }) => ({
    ...segment,
    tokens: decodeTokens(segment.id, segment.baselineText, segment.tokens),
  }));
  const tokens = pageTokensOf(segments);
  if (!wireAnalysis) return { ...page, segments };
  const { morphemes: wireMorphemes, ...analysis } = wireAnalysis;
  const morphemes = decodeTable(wireMorphemes, tokens);
  let morphemesTaken = 0;
  const tokenAnalyses = decodeTable(analysis.tokenAnalyses, tokens).map((payload) => {
    const { morphemes: count } = payload;
    if (typeof count !== 'number') return payload;
    morphemesTaken += count;
    return { ...payload, morphemes: morphemes.slice(morphemesTaken - count, morphemesTaken) };
  });
  const phraseAnalyses = decodeTable(analysis.phraseAnalyses, tokens);
  const segmentAnalyses = decodeTable(analysis.segmentAnalyses, tokens);
  const tokenPayloads = placesOf(idsOf(tokenAnalyses));
  return {
    ...page,
    segments,
    analysis: {
      ...analysis,
      tokenAnalysisLinks: decodeTable(analysis.tokenAnalysisLinks, tokens, tokenPayloads),
      phraseAnalysisLinks: decodeTable(
        analysis.phraseAnalysisLinks,
        tokens,
        placesOf(idsOf(phraseAnalyses)),
      ),
      segmentAnalysisLinks: decodeTable(
        analysis.segmentAnalysisLinks,
        tokens,
        placesOf(idsOf(segmentAnalyses)),
      ),
      tokenAnalyses,
      phraseAnalyses,
      segmentAnalyses,
      poolBuckets: decodeBuckets(analysis.poolBuckets, tokenPayloads),
    },
  };
}
