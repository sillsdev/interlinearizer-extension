/** Thrown where a project whose analysis the C# store holds would open on, or load into, a draft. */
export class StoreOffError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StoreOffError';
  }
}
