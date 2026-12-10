import type { LocalizeKey } from 'platform-bible-utils';

/**
 * The shape revision this build produces, carried by every project and draft record as its
 * `modelVersion`.
 *
 * Bump it whenever a change to the persisted shape would leave an older record unreadable as-is —
 * that is what gives a reader a fact to branch on. Because the stamp asserts that the record
 * matches this revision, a read-modify-write must bring an older record up to this shape before
 * stamping it.
 */
export const CURRENT_MODEL_VERSION = 1;

/**
 * Phrase in every refusal by {@link assertSupportedModelVersion}, by which a refusal is known from
 * its message alone.
 */
const NEWER_THAN_SUPPORTED = 'newer than this build supports';

/**
 * Refuses a stored record stamped with a shape revision higher than {@link CURRENT_MODEL_VERSION}: a
 * newer build wrote it, in a shape this build cannot represent. Reading it would present a partial
 * record as a whole one, and since every write stamps the current revision, writing it back would
 * relabel it as this shape — a lie the build that understands the record would then have to unpick.
 * Refusing at the storage boundary leaves it intact on disk for that build instead.
 *
 * A record with no usable stamp claims nothing about a shape this build cannot read, so it is left
 * to the validation each read already applies.
 *
 * @param record - The record as parsed from storage, before any validation.
 * @param description - Names the record in the error, e.g. `project abc`.
 * @throws {Error} If the stamp is a number higher than this build's revision.
 */
export function assertSupportedModelVersion(record: unknown, description: string): void {
  if (!record || typeof record !== 'object' || !('modelVersion' in record)) return;
  const { modelVersion } = record;
  if (typeof modelVersion === 'number' && modelVersion > CURRENT_MODEL_VERSION) {
    throw new Error(
      `Interlinearizer: ${description} has model version ${modelVersion}, which is ${NEWER_THAN_SUPPORTED} (${CURRENT_MODEL_VERSION})`,
    );
  }
}

/**
 * Whether `failure` is a refusal by {@link assertSupportedModelVersion}, so that the user can be
 * told to update rather than to try again. Accepts the thrown error, or the plain object that it
 * becomes once it crosses PAPI.
 */
export function isNewerModelVersionRefusal(failure: unknown): boolean {
  const message =
    failure && typeof failure === 'object' && 'message' in failure ? failure.message : failure;
  return typeof message === 'string' && message.includes(NEWER_THAN_SUPPORTED);
}

/**
 * The notice to show for `failure`: the one telling the user to update when `failure` refuses a
 * newer record, or else `otherwise`.
 */
export function failureNotice(failure: unknown, otherwise: LocalizeKey): LocalizeKey {
  return isNewerModelVersionRefusal(failure)
    ? '%interlinearizer_error_newer_model_version%'
    : otherwise;
}
