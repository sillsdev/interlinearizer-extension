/**
 * @file The Lexicon extension's network events this extension follows. Restated here for the reason
 *   `lexicon-extension-commands.d.ts` gives about that extension's commands: its own declarations
 *   reach a build only where it is installed, which neither CI nor a fresh clone can assume.
 *
 *   A declaration that drifts from that extension's own is a build error wherever both are installed,
 *   which is the point: the two are changed together. The payload arrives from another extension
 *   over PAPI, which enforces nothing, so every read of one defends itself.
 */

declare module 'papi-shared-types' {
  export interface NetworkEvents {
    /**
     * Emitted when entries of a FieldWorks Lite lexicon change, whether through the Lexicon
     * extension, in FieldWorks Lite, or by a sync with Lexbox. Best effort: a change can go
     * unreported, as while FieldWorks Lite is starting, and an FwData lexicon edited in FieldWorks
     * reports nothing.
     */
    'lexicon.onEntriesChanged': {
      /** The lexicon, named as the `lexicon.lexiconCode` project setting names it. */
      lexiconCode: string;
      lexiconType: 'FwData' | 'Harmony';
      /** Entries added or edited, a change to one of their senses included. */
      changedEntryIds: string[];
      deletedEntryIds: string[];
    };
  }
}
