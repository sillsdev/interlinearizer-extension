import {
  assertSupportedModelVersion,
  CURRENT_MODEL_VERSION,
  failureNotice,
  isNewerModelVersionRefusal,
} from '../../types/model-version';

/** The error that refusing a record stamped one revision past this build throws. */
function newerRefusal(): Error {
  try {
    assertSupportedModelVersion({ modelVersion: CURRENT_MODEL_VERSION + 1 }, 'project p');
  } catch (e) {
    if (e instanceof Error) return e;
    throw e;
  }
  throw new Error('expected the newer record to be refused');
}

describe('isNewerModelVersionRefusal', () => {
  it('recognizes the refusal of a newer record', () => {
    expect(isNewerModelVersionRefusal(newerRefusal())).toBe(true);
  });

  it('recognizes the refusal as a plain object carrying its message, as it arrives across PAPI', () => {
    expect(isNewerModelVersionRefusal({ message: newerRefusal().message })).toBe(true);
  });

  it('recognizes the refusal when given only its message string', () => {
    expect(isNewerModelVersionRefusal(newerRefusal().message)).toBe(true);
  });

  it('does not take another failure for a refusal', () => {
    expect(isNewerModelVersionRefusal(new Error('disk full'))).toBe(false);
  });

  it('does not take an undefined failure for a refusal', () => {
    expect(isNewerModelVersionRefusal(undefined)).toBe(false);
  });
});

describe('failureNotice', () => {
  it('tells the user to update when a newer record was refused', () => {
    expect(failureNotice(newerRefusal(), '%interlinearizer_error_load_projects_failed%')).toBe(
      '%interlinearizer_error_newer_model_version%',
    );
  });

  it('keeps the given notice for any other failure', () => {
    expect(
      failureNotice(new Error('disk full'), '%interlinearizer_error_load_projects_failed%'),
    ).toBe('%interlinearizer_error_load_projects_failed%');
  });
});
