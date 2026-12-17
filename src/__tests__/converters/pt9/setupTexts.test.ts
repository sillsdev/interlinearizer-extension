/// <reference types="jest" />

import type { Pt9InterlinearSetup } from 'platform-scripture';
import { isPt9SetupTextsList, mapPt9SetupTexts } from '../../../converters/pt9/setupTexts';

const MODEL_ID = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const OUTPUT_ID = 'ffeeddccbbaa99887766554433221100ffeeddcc';

/** A setup with neither a model nor an output text, which a test fills in. */
function setup(fields: Partial<Pt9InterlinearSetup> = {}): Pt9InterlinearSetup {
  return {
    type: 'Glossing',
    languageId: 'en',
    fontSize: 0,
    rightToLeft: false,
    modelIsResource: false,
    relatedLanguages: false,
    exportOnApprove: false,
    ...fields,
  };
}

/** A setup naming both a model and an output text, each by id. */
const BOTH_TEXTS = setup({
  modelScrTextName: 'MDL',
  modelScrTextId: MODEL_ID,
  exportScrTextName: 'OUT',
  exportScrTextId: OUTPUT_ID,
});

describe('mapPt9SetupTexts', () => {
  it('maps each text to the PT10 project whose id matches it ignoring case', () => {
    const texts = mapPt9SetupTexts([BOTH_TEXTS], [OUTPUT_ID.toUpperCase(), MODEL_ID.toUpperCase()]);

    expect(texts).toStrictEqual([
      {
        languageId: 'en',
        modelText: { name: 'MDL', projectId: MODEL_ID.toUpperCase(), isResource: false },
        outputText: { name: 'OUT', projectId: OUTPUT_ID.toUpperCase() },
      },
    ]);
  });

  it('leaves out the project of a text that no PT10 project matches', () => {
    const texts = mapPt9SetupTexts([BOTH_TEXTS], []);

    expect(texts).toStrictEqual([
      {
        languageId: 'en',
        modelText: { name: 'MDL', isResource: false },
        outputText: { name: 'OUT' },
      },
    ]);
  });

  it('leaves out the project of a text that has no id', () => {
    const texts = mapPt9SetupTexts([setup({ exportScrTextName: 'OUT' })], [OUTPUT_ID]);

    expect(texts[0].outputText).toStrictEqual({ name: 'OUT' });
  });

  it('marks a resource model text', () => {
    const texts = mapPt9SetupTexts([setup({ modelScrTextName: 'RES', modelIsResource: true })], []);

    expect(texts[0].modelText).toStrictEqual({ name: 'RES', isResource: true });
  });

  it('names no model text for a model-less setup that still carries a model id', () => {
    const texts = mapPt9SetupTexts([setup({ modelScrTextId: MODEL_ID })], [MODEL_ID]);

    expect(texts).toStrictEqual([{ languageId: 'en' }]);
  });

  it('keeps one entry per setup, in setup order, a setup without a language included', () => {
    const texts = mapPt9SetupTexts(
      [setup({ languageId: 'fr' }), setup({ languageId: undefined }), setup()],
      [],
    );

    expect(texts).toStrictEqual([{ languageId: 'fr' }, {}, { languageId: 'en' }]);
  });
});

describe('isPt9SetupTextsList', () => {
  it('accepts setups that name texts with and without a project', () => {
    expect(
      isPt9SetupTextsList([
        {
          languageId: 'en',
          modelText: { name: 'MDL', projectId: 'A1', isResource: false },
          outputText: { name: 'OUT' },
        },
        {},
      ]),
    ).toBe(true);
  });

  it('rejects a value that is not a list', () => {
    expect(isPt9SetupTextsList(undefined)).toBe(false);
  });

  it('rejects an entry that is not an object', () => {
    expect(isPt9SetupTextsList(['MDL'])).toBe(false);
  });

  it('rejects a text without a name', () => {
    expect(isPt9SetupTextsList([{ outputText: { projectId: 'A1' } }])).toBe(false);
  });

  it('rejects a text whose project id is not a string', () => {
    expect(isPt9SetupTextsList([{ modelText: { name: 'MDL', projectId: 1 } }])).toBe(false);
  });

  it('rejects a text that is not an object', () => {
    expect(isPt9SetupTextsList([{ outputText: 'OUT' }])).toBe(false);
  });
});
