import type { ChangeId } from 'interlinearizer';
import type { AppliedChangeSet } from './analysis-repository';
import type { EditStep } from './edit-step';
import type { PoolRead } from './segment-pages';

/**
 * What a session answers an edit, an undo or a redo with.
 *
 * `poolBuckets` holds the bucket of each form whose payloads or token links the changes created,
 * updated or deleted.
 */
export type CommandReply = {
  changeId: ChangeId;
  /** The changes applied, naming the edit's intent. */
  changes: AppliedChangeSet;
  /** The books whose boundaries the changes moved. */
  resegmentedBooks: string[];
  /** The books in which the changes put or removed a stale free translation that the view places. */
  staleTranslationBooks: string[];
  /** The books in which the changes put or removed a stale token or phrase link. */
  staleGlossBooks: string[];
  /** Whether the session has an edit to undo, as of this reply. */
  canUndo: boolean;
  /** Whether the session has an undone edit to redo, as of this reply. */
  canRedo: boolean;
  /**
   * Whether an undo or redo left the draft unsaved. For an edit, `false` on the C# store, which
   * commits each edit; absent on a draft, whose changes mark it unsaved unless the edit said
   * otherwise.
   */
  dirty?: boolean;
  /** The step that the edit was recorded as; absent when it was recorded with none. */
  step?: EditStep;
} & PoolRead;
