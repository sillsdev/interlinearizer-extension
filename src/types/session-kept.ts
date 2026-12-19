const SESSION_KEPT = 'the session was left open';

/** Marks `failure` as one that left the source's session open, keeping its message. */
export function sessionKept(failure: unknown): Error {
  const message = failure instanceof Error ? failure.message : String(failure);
  return new Error(`${message}; ${SESSION_KEPT}`);
}

/**
 * Whether `failure` was wrapped by {@link sessionKept}. Accepts the error, its message, or the plain
 * object that the error becomes once it crosses PAPI.
 */
export function isSessionKept(failure: unknown): boolean {
  const message =
    failure && typeof failure === 'object' && 'message' in failure ? failure.message : failure;
  return typeof message === 'string' && message.includes(SESSION_KEPT);
}
