import type { Pt9InterlinearSetup } from 'platform-scripture';

/** A text that a PT9 interlinear setup names, paired with its PT10 counterpart when one exists. */
export interface Pt9SetupText {
  /** The text's short name as PT9 stored it. */
  name: string;
  /** The id of the PT10 project that is this text; absent when no PT10 project has its id. */
  projectId?: string;
}

/** The model and output texts of one PT9 interlinear setup. */
export interface Pt9SetupTexts {
  /** The gloss language that the setup belongs to, as PT9 wrote it. */
  languageId?: string;
  /** The text the setup glosses against; absent when the setup has none. */
  modelText?: Pt9SetupText & { isResource: boolean };
  /** The text that approved verses export to; absent when the setup exports nowhere. */
  outputText?: Pt9SetupText;
}

/**
 * Names the model and output texts of each PT9 setup, one entry per setup in setup order, and maps
 * each text to the PT10 project among `projectIds` that has its id. Ids match ignoring case; PT9
 * and PT10 write them in different letter case.
 */
export function mapPt9SetupTexts(
  setups: readonly Pt9InterlinearSetup[],
  projectIds: readonly string[],
): Pt9SetupTexts[] {
  const projectIdByKey = new Map(projectIds.map((id) => [id.toUpperCase(), id]));
  const text = (name: string, pt9Id: string | undefined): Pt9SetupText => {
    const projectId = pt9Id === undefined ? undefined : projectIdByKey.get(pt9Id.toUpperCase());
    return projectId === undefined ? { name } : { name, projectId };
  };
  return setups.map((setup) => {
    const texts: Pt9SetupTexts = {};
    if (setup.languageId !== undefined) texts.languageId = setup.languageId;
    // A model-less setup still carries a model id, which PT9 mints as a settings key. Only the name
    // says whether the setup has a model.
    if (setup.modelScrTextName !== undefined)
      texts.modelText = {
        ...text(setup.modelScrTextName, setup.modelScrTextId),
        isResource: setup.modelIsResource,
      };
    if (setup.exportScrTextName !== undefined)
      texts.outputText = text(setup.exportScrTextName, setup.exportScrTextId);
    return texts;
  });
}

/** Whether a value parsed from JSON is a {@link Pt9SetupText}. */
function isSetupText(value: unknown): boolean {
  return (
    !!value &&
    typeof value === 'object' &&
    'name' in value &&
    typeof value.name === 'string' &&
    (!('projectId' in value) || typeof value.projectId === 'string')
  );
}

/** Whether a value parsed from JSON is a setup-text list. */
export function isPt9SetupTextsList(value: unknown): value is Pt9SetupTexts[] {
  return (
    Array.isArray(value) &&
    value.every(
      (setup) =>
        !!setup &&
        typeof setup === 'object' &&
        (!('modelText' in setup) || isSetupText(setup.modelText)) &&
        (!('outputText' in setup) || isSetupText(setup.outputText)),
    )
  );
}
