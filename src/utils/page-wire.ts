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

/** The shape of a packed UUID, which no id that is left as it is may have. */
const PACKED = /^[\w-]{22}$/;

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

/**
 * `id` packed when it is a UUID, and otherwise as it is.
 *
 * @throws When `id` is not a UUID but is shaped like a packed one, because it would read back as a
 *   UUID.
 */
function packId(id: string): string {
  if (isUuid(id)) return packUuid(id);
  if (PACKED.test(id)) throw new Error(`Page ids shaped like a packed UUID are unsupported: ${id}`);
  return id;
}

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

/** An id that {@link packId} wrote, read back. */
function unpackId(id: string): string {
  return PACKED.test(id) ? unpackUuid(id) : id;
}

/**
 * How a table writes a column shorter, where the record's own value is a string:
 *
 * - `uuid`: packed, when it is a UUID.
 * - `payload`: an id of a payload on the page as the payload's place among the page's payloads of its
 *   kind, and otherwise as `uuid`.
 * - `created`: a `createdAt` that names an exact millisecond, as how many milliseconds it follows the
 *   {@link WireTable}'s `base`.
 * - `updated`: an `updatedAt` that names an exact millisecond, as how many milliseconds it follows an
 *   exact `createdAt`.
 */
type Transform = 'uuid' | 'payload' | 'created' | 'updated';

type TableSchema = Readonly<{
  /** The transform of each column that the table writes shorter, by column key. */
  columns: Readonly<Record<string, Transform>>;
  /** Keys whose object values take one column per key of their own, such as `token.tokenRef`. */
  spread: readonly string[];
}>;

const RECORD_COLUMNS = { id: 'uuid', createdAt: 'created', updatedAt: 'updated' } as const;

const LINK_COLUMNS = { ...RECORD_COLUMNS, analysisId: 'payload' } as const;

const TOKEN_LINKS: TableSchema = { columns: LINK_COLUMNS, spread: ['token'] };

const LINKS: TableSchema = { columns: LINK_COLUMNS, spread: [] };

const GLOSSED_PAYLOADS: TableSchema = { columns: RECORD_COLUMNS, spread: ['gloss'] };

const PAYLOADS: TableSchema = { columns: RECORD_COLUMNS, spread: [] };

const MORPHEMES: TableSchema = { columns: { id: 'uuid' }, spread: ['gloss'] };

function isSpreadable(
  schema: TableSchema,
  key: string,
  value: unknown,
): value is Record<string, unknown> {
  return (
    schema.spread.includes(key) &&
    value instanceof Object &&
    !Array.isArray(value) &&
    Object.keys(value).length > 0
  );
}

/**
 * Records as rows that share key lists. Each row starts with the index of its record's keys in
 * `keys`, then holds the record's values in that order, each column written as its table's
 * {@link TableSchema} says.
 */
type WireTable = Readonly<{
  keys: readonly (readonly string[])[];
  /** The epoch milliseconds that each `created` column counts from. */
  base: number;
  rows: readonly unknown[][];
}>;

/** The ids of a table's records in order, for another table to name by their place among them. */
type Places = Readonly<{ ids: readonly string[]; placeOf: ReadonlyMap<string, number> }>;

function placesOf(ids: readonly string[]): Places {
  return { ids, placeOf: new Map(ids.map((id, place) => [id, place])) };
}

function idsOf(records: readonly Readonly<Record<string, unknown>>[]): string[] {
  return records.map(({ id }) => String(id));
}

const NO_PLACES: Places = { ids: [], placeOf: new Map() };

function stringAt(record: object, key: string): string {
  const value = Reflect.get(record, key);
  return typeof value === 'string' ? value : '';
}

function encodeTable(
  records: readonly object[],
  schema: TableSchema,
  payloads: Places = NO_PLACES,
): WireTable {
  const { columns } = schema;
  const created = records.map((record) =>
    columns.createdAt === 'created' ? millisecondsOf(stringAt(record, 'createdAt')) : undefined,
  );
  const base = created.reduce<number>((least, ms) => Math.min(least, ms ?? least), Infinity);
  const keys: string[][] = [];
  const shapes = new Map<string, number>();
  const rows = records.map((record, at) => {
    const createdMs = created[at];
    const createdAt = stringAt(record, 'createdAt');
    const updatedAt = stringAt(record, 'updatedAt');
    let updatedMs: number | undefined;
    if (createdMs !== undefined)
      updatedMs = updatedAt === createdAt ? createdMs : millisecondsOf(updatedAt);
    const encode = (key: string, value: unknown): unknown => {
      switch (columns[key]) {
        case 'uuid':
          return packId(String(value));
        case 'payload':
          return payloads.placeOf.get(String(value)) ?? packId(String(value));
        case 'created':
          return createdMs === undefined ? value : createdMs - base;
        case 'updated':
          return createdMs === undefined || updatedMs === undefined ? value : updatedMs - createdMs;
        default:
          return value;
      }
    };
    const recordKeys: string[] = [];
    const row: unknown[] = [0];
    Object.keys(record).forEach((key) => {
      const value = Reflect.get(record, key);
      if (isSpreadable(schema, key, value))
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
  return { keys, base: Number.isFinite(base) ? base : 0, rows };
}

/** How a column of a shape is read back: under `key`, or under `inner` of the object at `key`. */
type Column = Readonly<{ key: string; inner?: string; transform?: Transform }>;

function columnsOf(shape: readonly string[], { columns }: TableSchema): Column[] {
  return shape.map((name) => {
    const dot = name.indexOf('.');
    const transform = columns[name];
    return dot < 0
      ? { key: name, transform }
      : { key: name.slice(0, dot), inner: name.slice(dot + 1), transform };
  });
}

function decodeTable(
  { keys, base, rows }: WireTable,
  schema: TableSchema,
  payloads: Places = NO_PLACES,
): Record<string, unknown>[] {
  const shapes = keys.map((shape) => columnsOf(shape, schema));
  const decode = ({ transform }: Column, value: unknown): unknown => {
    switch (transform) {
      case 'uuid':
        return unpackId(String(value));
      case 'payload':
        return typeof value === 'number' ? payloads.ids[value] : unpackId(String(value));
      default:
        return value;
    }
  };
  return rows.map((row) => {
    const record: Record<string, unknown> = {};
    const columns = shapes[Number(row[0])];
    for (let at = 0; at < columns.length; at += 1) {
      const column = columns[at];
      const { key, inner } = column;
      const value = decode(column, row[at + 1]);
      if (inner !== undefined) {
        const spread = record[key];
        if (isSpreadable(schema, key, spread)) spread[inner] = value;
        else record[key] = { [inner]: value };
      } else record[key] = value;
    }
    const { createdAt, updatedAt } = record;
    if (typeof createdAt === 'number') {
      record.createdAt = new Date(base + createdAt).toISOString();
      if (typeof updatedAt === 'number')
        record.updatedAt =
          updatedAt === 0 ? record.createdAt : new Date(base + createdAt + updatedAt).toISOString();
    }
    return record;
  });
}

/**
 * Each pool bucket as its payload ids and approval counts in turn. An id of a payload on the page
 * is the payload's place among the page's token payloads. Any other id is packed when it is a
 * UUID.
 */
type WireBuckets = Readonly<Record<string, readonly (string | number)[]>>;

function encodeBuckets(buckets: PoolBuckets, payloads: Places): WireBuckets {
  return Object.fromEntries(
    Object.entries(buckets).map(([form, bucket]) => [
      form,
      bucket.flatMap(({ analysisId, frequency }) => [
        payloads.placeOf.get(analysisId) ?? packId(analysisId),
        frequency,
      ]),
    ]),
  );
}

function decodeBuckets(buckets: WireBuckets, payloads: Places): PoolBuckets {
  const idOf = (id: string | number) => (typeof id === 'number' ? payloads.ids[id] : unpackId(id));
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

/**
 * Writes a segment page as a compact JSON string for PAPI. {@link decodeSegmentPage} reads it back.
 *
 * @throws When an id on the page is not a UUID but is shaped like a packed one.
 */
export function encodeSegmentPage({
  segments,
  analysis,
  ...page
}: SegmentPage<ReadonlySegment>): string {
  const tokenPayloads = placesOf(analysis?.tokenAnalyses.map(({ id }) => id) ?? []);
  return JSON.stringify({
    ...page,
    segments: segments.map((segment) => ({ ...segment, tokens: encodeTokens(segment) })),
    ...(analysis && {
      analysis: {
        ...analysis,
        tokenAnalysisLinks: encodeTable(analysis.tokenAnalysisLinks, TOKEN_LINKS, tokenPayloads),
        phraseAnalysisLinks: encodeTable(
          analysis.phraseAnalysisLinks,
          LINKS,
          placesOf(analysis.phraseAnalyses.map(({ id }) => id)),
        ),
        segmentAnalysisLinks: encodeTable(
          analysis.segmentAnalysisLinks,
          LINKS,
          placesOf(analysis.segmentAnalyses.map(({ id }) => id)),
        ),
        tokenAnalyses: encodeTable(
          analysis.tokenAnalyses.map((payload) =>
            payload.morphemes ? { ...payload, morphemes: payload.morphemes.length } : payload,
          ),
          GLOSSED_PAYLOADS,
        ),
        phraseAnalyses: encodeTable(analysis.phraseAnalyses, GLOSSED_PAYLOADS),
        segmentAnalyses: encodeTable(analysis.segmentAnalyses, PAYLOADS),
        poolBuckets: encodeBuckets(analysis.poolBuckets, tokenPayloads),
        morphemes: encodeTable(
          analysis.tokenAnalyses.flatMap(({ morphemes }) => morphemes ?? []),
          MORPHEMES,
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
  if (!wireAnalysis) return { ...page, segments };
  const { morphemes: wireMorphemes, ...analysis } = wireAnalysis;
  const morphemes = decodeTable(wireMorphemes, MORPHEMES);
  let morphemesTaken = 0;
  const tokenAnalyses = decodeTable(analysis.tokenAnalyses, GLOSSED_PAYLOADS).map((payload) => {
    const { morphemes: count } = payload;
    if (typeof count !== 'number') return payload;
    morphemesTaken += count;
    return { ...payload, morphemes: morphemes.slice(morphemesTaken - count, morphemesTaken) };
  });
  const phraseAnalyses = decodeTable(analysis.phraseAnalyses, GLOSSED_PAYLOADS);
  const segmentAnalyses = decodeTable(analysis.segmentAnalyses, PAYLOADS);
  const tokenPayloads = placesOf(idsOf(tokenAnalyses));
  return {
    ...page,
    segments,
    analysis: {
      ...analysis,
      tokenAnalysisLinks: decodeTable(analysis.tokenAnalysisLinks, TOKEN_LINKS, tokenPayloads),
      phraseAnalysisLinks: decodeTable(
        analysis.phraseAnalysisLinks,
        LINKS,
        placesOf(idsOf(phraseAnalyses)),
      ),
      segmentAnalysisLinks: decodeTable(
        analysis.segmentAnalysisLinks,
        LINKS,
        placesOf(idsOf(segmentAnalyses)),
      ),
      tokenAnalyses,
      phraseAnalyses,
      segmentAnalyses,
      poolBuckets: decodeBuckets(analysis.poolBuckets, tokenPayloads),
    },
  };
}
