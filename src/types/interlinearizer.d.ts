/**
 * @file Extension type declaration file. Platform.Bible shares this with other extensions. Types
 *   exposed here (and in papi-shared-types) are available to other extensions.
 */

declare module 'papi-shared-types' {
  export interface NetworkEvents {
    /**
     * Emitted when the Undo button of a notification an Interlinearizer WebView sent is clicked,
     * naming the notification so the WebView that sent it can undo the edit it offered.
     */
    'interlinearizer.onUndoFromNotification': { notificationId: string | number };
    /**
     * Emitted when what a view shows of a session's analysis or text changes, so that the view
     * refetches what the change touched. The event names what each change to the session's analysis
     * touched, re-anchoring included. A Scripture edit is named as a book touched whole.
     */
    'interlinearizer.onAnalysisChanged': import('interlinearizer').SessionAnalysisChange;
    /**
     * Emitted while opening a session moves a saved project's analysis to the C# store: before the
     * move's first apply of records and after each one.
     */
    'interlinearizer.onStoreMoveProgress': {
      sourceProjectId: string;
      interlinearProjectId: string;
      /** How many of the project's records the C# store holds. */
      moved: number;
      /** How many records the project holds. */
      total: number;
    };
  }

  /** Project-level settings contributed by the Interlinearizer extension. */
  export interface ProjectSettingTypes {
    /**
     * When true, the Interlinearizer displays a continuous horizontal token scroll strip above the
     * chapter segments. When false, only chapter segments are shown in token-chip mode.
     */
    'interlinearizer.continuousScroll': boolean;
    /**
     * When true, each word token displays its morpheme breakdown and per-morpheme glosses beneath
     * the token-level gloss input. `'auto'`, the value of an unset or reset setting, means on.
     */
    'interlinearizer.showMorphology': boolean | 'auto';
    /**
     * When true, each segment displays a free-translation input beneath its tokens (token-chip
     * mode) or its baseline text (continuous-scroll mode). `'auto'` until the user first sets it,
     * meaning on only for an analysis that already holds a free translation.
     */
    'interlinearizer.showFreeTranslation': boolean | 'auto';
  }

  /**
   * Command handler signatures contributed by the Interlinearizer extension to the PAPI command
   * bus.
   */
  export interface CommandHandlers {
    /**
     * Served by the interlinearizer's C# host: one method of its analysis repository, taking one
     * object of named fields.
     */
    [command: `interlinearizer.repository.${string}`]: (args: object) => Promise<unknown>;

    /**
     * Opens the Interlinearizer for the project associated with the given WebView ID. Called from
     * WebView context menus, which pass the tab's WebView ID as the argument. Falls back to a
     * project picker dialog if the WebView has no project or no ID is given.
     *
     * @returns A promise that resolves to the opened WebView ID, or `undefined` if the user
     *   dismissed the picker without selecting a project.
     * @throws If reading the WebView's definition, showing the project picker, or opening the
     *   WebView fails.
     */
    'interlinearizer.openForWebView': (webViewId?: string) => Promise<string | undefined>;

    /**
     * Creates a new interlinearizer project for the given source project. Called from the WebView
     * after the user fills in the create-project modal.
     *
     * @param sourceProjectId - Platform.Bible project ID of the source text to interlinearize.
     * @param analysisLanguages - BCP 47 tags for all languages used in glosses and annotations
     *   (e.g. `['en']`). LCM: one per writing system present on `IWfiGloss.Form`. Paratext: one per
     *   merged `GlossLanguage` file. BT Extension: typically one language.
     * @param targetProjectId - Platform.Bible project ID of the target text. Required for BT
     *   Extension projects so that `AlignmentLink.targetEndpoints` can be resolved at runtime.
     *   Omitted for analysis-only projects (LCM, PT9 single-sided).
     * @param name - User-facing name for the project.
     * @param description - User-facing description for the project.
     * @returns The persisted project's `InterlinearProjectSummary` serialized as a JSON string.
     * @throws If storage fails. The error is logged and an error notification is sent before
     *   rethrowing so callers do not need to send a second notification.
     */
    'interlinearizer.createProject': (
      sourceProjectId: string,
      analysisLanguages: string[],
      targetProjectId?: string,
      name?: string,
      description?: string,
    ) => Promise<string>;

    /**
     * Lists the interlinearizer projects belonging to the given source project. The WebView uses
     * this to populate the project picker and to decide whether to show "create new" vs "select
     * existing" on first open.
     *
     * @param sourceProjectId - Platform.Bible project ID of the source text to query.
     * @returns A JSON string containing the projects' summaries, with no analysis; `"[]"` when none
     *   exist. A project whose saved copy holds no analysis is listed without an analysis count or
     *   books when the C# host may hold its analysis.
     * @throws {SyntaxError} If the stored project summaries contain invalid JSON.
     * @throws {Error} If the stored project summaries were written by a newer build, or are
     *   corrupt.
     * @throws If `papi.storage.readUserData` rejects for a reason other than the file not existing
     *   (propagated from the storage layer). Callers can use this to distinguish a storage outage
     *   from a legitimately empty list.
     */
    'interlinearizer.getProjectsForSource': (sourceProjectId: string) => Promise<string>;

    /**
     * Deletes an interlinearizer project by UUID, with its copy on the C# store. While the store is
     * off, a failure to delete that copy is only logged. No-ops silently if the project does not
     * exist.
     *
     * @throws If Send/Receive blocks edits on the project's source.
     * @throws If a session edits the project on the C# store, or, while the store is on, if the
     *   host fails to delete its copy.
     * @throws {SyntaxError} If the stored project summaries contain invalid JSON.
     * @throws {Error} If the stored project summaries were written by a newer build, or are
     *   corrupt.
     * @throws If reading the summaries fails for a reason other than the file not existing, or
     *   writing them fails. Every failure is logged and surfaced as an error notification before
     *   being re-thrown.
     */
    'interlinearizer.deleteProject': (interlinearProjectId: string) => Promise<void>;

    /**
     * Opens the project-selector modal in the Interlinearizer WebView. The backend registers this
     * command to make it visible to the platform menu system; all logic executes in the WebView.
     */
    'interlinearizer.openSelectProjectModal': () => Promise<void>;

    /**
     * Opens the create-project modal in the Interlinearizer WebView. The backend registers this
     * command to make it visible to the platform menu system; all logic executes in the WebView.
     */
    'interlinearizer.openNewProjectModal': () => Promise<void>;

    /**
     * Opens the copy-to-editable dialog for the active read-only import in the Interlinearizer
     * WebView. The backend registers this command to make it visible to the platform menu system;
     * all logic executes in the WebView.
     */
    'interlinearizer.openCopyToEditableModal': () => Promise<void>;

    /**
     * Opens the project-info (metadata) modal for the active project in the Interlinearizer
     * WebView. The backend registers this command to make it visible to the platform menu system;
     * all logic executes in the WebView.
     */
    'interlinearizer.openProjectInfoModal': () => Promise<void>;

    /**
     * Opens the delete confirmation for the active project in the Interlinearizer WebView. The
     * backend registers this command to make it visible to the platform menu system; all logic
     * executes in the WebView.
     */
    'interlinearizer.openDeleteProjectModal': () => Promise<void>;

    /**
     * Saves the current draft's analysis to the active project (the Save target), or opens the Save
     * As modal when there is no active project. The backend registers this command to make it
     * visible to the platform menu system; all logic executes in the WebView.
     */
    'interlinearizer.save': () => Promise<void>;

    /**
     * Opens the Save As modal in the Interlinearizer WebView, where the user can save the draft to
     * a new project or overwrite an existing one. The backend registers this command to make it
     * visible to the platform menu system; all logic executes in the WebView.
     */
    'interlinearizer.openSaveAsModal': () => Promise<void>;

    /**
     * Opens the discard-changes dialog in the Interlinearizer WebView, where the user chooses to
     * discard the unsaved analysis of the currently viewed book or of the entire draft. The backend
     * registers this command to make it visible to the platform menu system; all logic executes in
     * the WebView.
     */
    'interlinearizer.openDiscardChangesModal': () => Promise<void>;

    /**
     * Opens the analysis catalog panel in the Interlinearizer WebView, listing every analysis the
     * draft records with its usage counts and locations. The backend registers this command to make
     * it visible to the platform menu system; all logic executes in the WebView.
     */
    'interlinearizer.openAnalysisCatalog': () => Promise<void>;

    /**
     * Opens the concordance panel beside the interlinear view. Registered in the backend only to
     * make it visible to the platform menu system; all logic executes in the WebView.
     */
    'interlinearizer.openConcordance': () => Promise<void>;

    /**
     * Turns the project's continuous-scroll setting on or off in the Interlinearizer WebView.
     * Registered in the backend only to make it visible to the platform menu system; all logic
     * executes in the WebView.
     */
    'interlinearizer.toggleContinuousScroll': () => Promise<void>;

    /**
     * Shows or hides morphology in the Interlinearizer WebView, flipping the project's setting.
     * Registered in the backend only to make it visible to the platform menu system; all logic
     * executes in the WebView.
     */
    'interlinearizer.toggleShowMorphology': () => Promise<void>;

    /**
     * Shows or hides free translation in the Interlinearizer WebView, flipping the project's
     * setting. Registered in the backend only to make it visible to the platform menu system; all
     * logic executes in the WebView.
     */
    'interlinearizer.toggleShowFreeTranslation': () => Promise<void>;

    /**
     * Takes the Interlinearizer WebView to the next segment to review in its book. Registered in
     * the backend only to make it visible to the platform menu system; all logic executes in the
     * WebView.
     */
    'interlinearizer.nextSegmentToReview': () => Promise<void>;

    /**
     * Takes the Interlinearizer WebView to the previous segment to review in its book. Registered
     * in the backend only to make it visible to the platform menu system; all logic executes in the
     * WebView.
     */
    'interlinearizer.previousSegmentToReview': () => Promise<void>;

    /**
     * Undoes the latest edit to the draft in the Interlinearizer WebView. The backend registers
     * this command to make it visible to the platform menu system; all logic executes in the
     * WebView.
     */
    'interlinearizer.undo': () => Promise<void>;

    /**
     * Redoes the most recently undone edit to the draft in the Interlinearizer WebView. The backend
     * registers this command to make it visible to the platform menu system; all logic executes in
     * the WebView.
     */
    'interlinearizer.redo': () => Promise<void>;

    /**
     * Undoes the draft edit a notification offered to undo, when the notification's Undo button is
     * clicked. Hands the click to the Interlinearizer WebView that sent the notification.
     */
    'interlinearizer.undoFromNotification': (notificationId: string | number) => Promise<void>;

    /**
     * Opens the lexicon software's own chooser to link this Paratext project to a lexicon. The
     * backend registers this command to make it visible to the platform menu system; all logic
     * executes in the WebView.
     */
    'interlinearizer.openLexiconChooser': () => Promise<void>;

    /**
     * Returns the summary of the interlinearizer project with the given UUID, without reading its
     * analysis.
     *
     * @returns JSON-stringified `InterlinearProjectSummary`, or `undefined` if no project by that
     *   UUID is listed.
     * @throws If the stored project summaries cannot be read (logged before rethrowing).
     */
    'interlinearizer.getProjectSummary': (
      interlinearProjectId: string,
    ) => Promise<string | undefined>;

    /**
     * Copies the source project's stored draft, its analysis and custom segment boundaries, into an
     * existing interlinearizer project. The copy reads the stored draft after the session's earlier
     * edits, so no analysis crosses the bus. A session on the C# store instead copies its project
     * over the one named, on the store and under fresh ids.
     *
     * @param sessionId - The session editing the draft. The copy runs in the session's turn. A
     *   session on a draft then marks its draft saved.
     * @param sourceProjectId - Platform.Bible source project ID whose draft to copy.
     * @param interlinearProjectId - UUID of the interlinearizer project to save into.
     * @param config - The target to set on the project in the same write. The project also takes
     *   the analysis languages of the draft being copied, so its declared configuration matches the
     *   glosses it receives. An absent `targetProjectId` clears the project's target binding. Omit
     *   `config` to leave the configuration unchanged. A draft that lists no analysis languages
     *   leaves it unchanged too, target included. A session on the C# store ignores `config`, and
     *   the project takes the copied languages and target.
     * @returns The saved project's `InterlinearProjectSummary` (with its refreshed `updatedAt`) as
     *   a JSON string, or `undefined` if no project with the given ID exists.
     * @throws If `sessionId` names no open session, or if storage fails.
     * @throws If the project is a Paratext 9 import, which is read-only, or is the project that a
     *   session on the C# store edits.
     * @throws If the session is on the C# store and Send/Receive blocks edits on its source.
     * @throws If the stored draft cannot be read whole. Each error is logged and an error
     *   notification is sent before rethrowing so callers do not need to send a second
     *   notification.
     */
    'interlinearizer.saveDraftToProject': (
      sessionId: string,
      sourceProjectId: string,
      interlinearProjectId: string,
      config?: Pick<import('interlinearizer').ProjectConfig, 'targetProjectId'>,
    ) => Promise<string | undefined>;

    /**
     * Creates an interlinearizer project holding a copy of the source project's stored draft, its
     * analysis and custom segment boundaries. Called from the WebView on Save As to a new project.
     * The copy reads the stored draft after the session's earlier edits. A session on the C# store
     * instead copies its project into the new one on the store, under fresh ids, leaving no book
     * out.
     *
     * @param sessionId - The session editing the draft. The copy runs in the session's turn. A
     *   session on a draft then marks its draft saved when no book is left out.
     * @param sourceProjectId - Platform.Bible source project ID whose draft to copy.
     * @param analysisLanguages - BCP 47 tags for the new project's analysis languages.
     * @param targetProjectId - Optional Platform.Bible project ID of the target text.
     * @param name - Optional user-facing name for the project.
     * @param description - Optional user-facing description for the project.
     * @returns The created project's summary and the books it left out, as a JSON `SavedAsProject`.
     * @throws If the session is on the C# store and Send/Receive blocks edits on its source.
     * @throws If `sessionId` names no open session, if the stored draft itself cannot be read, or
     *   if storage fails. Error is logged and an error notification is sent before rethrowing so
     *   callers do not need to send a second notification.
     */
    'interlinearizer.saveDraftAsProject': (
      sessionId: string,
      sourceProjectId: string,
      analysisLanguages: string[],
      targetProjectId?: string,
      name?: string,
      description?: string,
    ) => Promise<string>;

    /**
     * Outlines a book of the session's source as the session's draft segments it. The outline
     * counts each segment's orphaned free-translation cards and flags the segments that show a
     * stale gloss, phrase, or free translation. Before the session's first outline of a book, the
     * session re-anchors its draft to the book's text.
     *
     * @returns The `BookOutline` as `encodeBookOutline` writes it, or `undefined` when the project
     *   has no text for the book.
     * @throws If the book cannot be read or segmented, the session is not open, or its analysis
     *   cannot be read (logged before rethrowing).
     */
    'interlinearizer.getBookOutline': (
      address: { sessionId: string },
      bookId: string,
    ) => Promise<string | undefined>;

    /**
     * Summarizes the stale analyses that a book holds, segmented by the session's draft.
     *
     * @returns The `StaleSummary` as a JSON string, or `undefined` when the project has no text for
     *   the book.
     * @throws If the book cannot be read or segmented, the session is not open, or its analysis
     *   cannot be read (logged before rethrowing).
     */
    'interlinearizer.getStaleSummary': (args: {
      sessionId: string;
      bookId: string;
    }) => Promise<string | undefined>;

    /**
     * Lists once each the senses named by approved analyses in a book that store no gloss in the
     * session's analysis language. The view shows such an analysis's gloss only where its sense has
     * one in that language. Only the lexicon can tell which senses do.
     *
     * @returns The `SenseRef` array as a JSON string, or `undefined` when the project has no text
     *   for the book.
     * @throws If the book cannot be read or segmented, the session is not open, or its analysis
     *   cannot be read (logged before rethrowing).
     */
    'interlinearizer.listSenseRefsToReview': (args: {
      sessionId: string;
      bookId: string;
    }) => Promise<string | undefined>;

    /**
     * Finds the nearest segment of a book, segmented by the session's draft, that needs review,
     * searching after or before the reader's place without wrapping around. A segment needs review
     * when it shows a stale analysis. It also needs review when one of its words has no approved
     * token or phrase analysis glossed in the session's analysis language. An analysis counts as
     * glossed when it names a sense among `glossedSenseRefs`, the senses whose gloss the view shows
     * in that language.
     *
     * @returns The `ReviewTarget` as a JSON string, or `undefined` when none needs review that way
     *   or the project has no text for the book.
     * @throws If the book cannot be read or segmented, the session is not open, or its analysis
     *   cannot be read (logged before rethrowing).
     */
    'interlinearizer.findSegmentToReview': (
      args: {
        sessionId: string;
        bookId: string;
        glossedSenseRefs: readonly import('interlinearizer').SenseRef[];
      } & import('./segment-pages').ReviewJump,
    ) => Promise<string | undefined>;

    /**
     * Serves the segments at indexes `[start, end)` of the book's outline, with the analysis the
     * session's draft holds for them; the range is clamped to the outline.
     *
     * @returns The `SegmentPage` as `encodeSegmentPage` writes it, or `undefined` when the project
     *   has no text for the book.
     * @throws If the book cannot be read or segmented, the session is not open, or its analysis
     *   cannot be read (logged before rethrowing).
     */
    'interlinearizer.getSegments': (
      address: { sessionId: string },
      bookId: string,
      start: number,
      end: number,
    ) => Promise<string | undefined>;

    /**
     * Reads the pool bucket of each of the normalized surface `forms`, with every payload that the
     * buckets name. A page sends only the payloads that its tokens offer before they are focused.
     *
     * @returns The `PoolRead` as a JSON string.
     * @throws If the session is not open, or its analysis cannot be read (logged before
     *   rethrowing).
     */
    'interlinearizer.getPoolAnalyses': (
      address: { sessionId: string },
      forms: string[],
    ) => Promise<string>;

    /**
     * Reports how far reading the whole text of the session's source has got, starting the
     * session's read when it has none.
     *
     * @returns Once the text's books are known, the `TextReadStatus` as a JSON string.
     * @throws If the books or the provider of their text cannot be got, or the session is not open;
     *   the next call tries again.
     */
    'interlinearizer.getTextReadStatus': (address: { sessionId: string }) => Promise<string>;

    /**
     * Reads again each book of the session source's whole text whose latest read failed. Does
     * nothing until every book has been read once. A change names `getTextReadStatus` as each book
     * is filed.
     *
     * @throws If the session is not open.
     */
    'interlinearizer.retryTextRead': (address: { sessionId: string }) => Promise<void>;

    /**
     * Starts the source project's draft over from `from`, closing the source's session first. A
     * session opened afterward has nothing to undo. Stored analysis that could not be read is
     * discarded.
     *
     * The host builds and writes the draft from `from`, so no draft crosses PAPI.
     *
     * @throws If `from` names a project that is not stored or that the C# store holds, or if
     *   reading that project, closing the session, or writing the draft fails. The error is logged
     *   and an error notification is sent before rethrowing; the stored draft is left as it was. A
     *   failure before the source's session starts to close leaves that session open, and the
     *   rethrown error is marked as such.
     */
    'interlinearizer.startDraftOver': (args: {
      sourceProjectId: string;
      from: import('interlinearizer').DraftStart;
    }) => Promise<void>;

    /**
     * Opens a session read-only on the Paratext 9 import `importProjectId` when given, otherwise on
     * the source project's draft, which saves to `interlinearProjectId` when given. When the source
     * has no project of the id named, the session opens on the draft, which then saves to no
     * project. A draft that holds analysis is then marked unsaved, unless the missing project was
     * an import. While projects open on the C# store, a session on a named interlinear project
     * other than an import edits that project there, first moving any analysis that the saved
     * project holds to the store and reporting `onStoreMoveProgress`, and an open that names none
     * creates a project and edits that. While they do not, an open of a project that the C# store
     * holds is refused. Closes the source's earlier session, if any. Warns the user of each book
     * whose stored analysis could not be read.
     *
     * @returns A JSON string of an `OpenedSession`.
     * @throws If both ids are given, an id names a project of the wrong kind, the C# store holds
     *   the named project while projects do not open there, or creating or finding the project,
     *   checking whether the C# store holds the project, opening it on the C# store, loading the
     *   analysis, or marking the draft unsaved fails. The error is logged and an error notification
     *   is sent before rethrowing, except for a refused newer model version, which is only logged.
     */
    'interlinearizer.openSession': (args: {
      sourceProjectId: string;
      interlinearProjectId?: string;
      importProjectId?: string;
    }) => Promise<string>;

    /**
     * Closes a session once the commands sent to it settle, refusing any sent after. Closing a
     * session that is not open does nothing.
     */
    'interlinearizer.closeSession': (
      args: import('interlinearizer').SessionCommandArgs,
    ) => Promise<void>;

    /**
     * Sets the project that a session's draft saves to: `interlinearProjectId`, or none when it is
     * absent. What there is to undo is kept.
     *
     * @throws If the session is read-only or not open, the source has no such project, that project
     *   is a Paratext 9 import, or reading the source's projects fails (logged before rethrowing).
     */
    'interlinearizer.setSaveTarget': (
      args: import('interlinearizer').SessionCommandArgs & { interlinearProjectId?: string },
    ) => Promise<void>;

    /**
     * Leaves a session's draft with no project to save to, now that its project is deleted. No
     * state that the session's history holds counts as saved any more, and the draft is marked
     * unsaved. The exception is an empty, saved draft, which stays saved.
     *
     * @throws If the session is read-only or not open, or reading the draft or marking it unsaved
     *   fails (logged before rethrowing).
     */
    'interlinearizer.detachFromProject': (
      args: import('interlinearizer').SessionCommandArgs,
    ) => Promise<void>;

    /**
     * Sets the language a session's glosses are read and written in. A new language is reported as
     * a change that names every query that reads the session's language.
     *
     * @throws If the session is not open (logged before rethrowing).
     */
    'interlinearizer.setAnalysisLanguage': (
      args: import('interlinearizer').SessionCommandArgs & {
        analysisLanguage: string;
      },
    ) => Promise<void>;

    /**
     * Reverts a session's latest edit not yet undone, re-anchoring what it restores to the current
     * text of each book re-anchored since. Marks the draft saved when it restores content the draft
     * was saved with, and unsaved otherwise.
     *
     * @returns A JSON string of the `CommandReply`: the changes that reverted the edit and
     *   re-anchored what the undo restored, with the pool buckets that they touched. The reply also
     *   carries the step that the edit was recorded as. `undefined` when there is none.
     * @throws If the session is read-only or not open, or re-anchoring, applying the changes or
     *   marking the draft saved fails (logged before rethrowing).
     */
    'interlinearizer.undoEdit': (
      args: import('interlinearizer').SessionEditArgs,
    ) => Promise<string | undefined>;

    /**
     * Redoes a session's latest undone edit, re-anchoring what it restores to the current text of
     * each book re-anchored since. Marks the draft saved when it restores content the draft was
     * saved with, and unsaved otherwise.
     *
     * @returns A JSON string of the `CommandReply`: the changes that redid the edit and re-anchored
     *   what the redo restored, with the pool buckets that they touched. The reply also carries the
     *   step that the edit was recorded as. `undefined` when there is none.
     * @throws If the session is read-only or not open, or re-anchoring, applying the changes or
     *   marking the draft saved fails (logged before rethrowing).
     */
    'interlinearizer.redoEdit': (
      args: import('interlinearizer').SessionEditArgs,
    ) => Promise<string | undefined>;

    /**
     * Reports where a session's derived indexes differ from ones built afresh from its records, for
     * debugging. Also reports where its stored shards differ from its records.
     *
     * @returns A JSON string of the index and shard differences; `"[]"` when none differ.
     * @throws If the session is not open, the stored draft is not valid JSON, or storage rejects a
     *   read (logged before rethrowing).
     */
    'interlinearizer.checkIndexes': (
      args: import('interlinearizer').SessionCommandArgs,
    ) => Promise<string>;

    /**
     * Reads a session's draft envelope: the draft without its analysis or boundaries. When the
     * draft lists no analysis language, the reply lists the session's; the session's first edit
     * stores it.
     *
     * @returns A JSON string of the `DraftEnvelope`.
     * @throws If the session is not open, or its draft cannot be loaded (logged before rethrowing).
     */
    'interlinearizer.getDraftEnvelope': (
      args: import('interlinearizer').SessionCommandArgs,
    ) => Promise<string>;

    /**
     * Writes a token's gloss in a session's analysis language; a blank value clears it.
     *
     * @returns A JSON string of the `CommandReply`: the changes it applied, with the pool buckets
     *   they touched.
     * @throws If the session is read-only or not open, or the edit is refused or fails (logged
     *   before rethrowing).
     */
    'interlinearizer.writeGloss': (
      args: import('interlinearizer').SessionEditArgs & {
        tokenRef: string;
        surfaceText: string;
        value: string;
      },
    ) => Promise<string>;

    /**
     * Approves a stored token analysis for a token, in place of any approval the token held.
     *
     * @returns A JSON string of the `CommandReply`: the changes it applied, with the pool buckets
     *   they touched.
     * @throws If the session is read-only or not open, or the edit is refused or fails (logged
     *   before rethrowing).
     */
    'interlinearizer.approveAnalysisForToken': (
      args: import('interlinearizer').SessionEditArgs & {
        tokenRef: string;
        surfaceText: string;
        analysisId: string;
      },
    ) => Promise<string>;

    /**
     * Writes a token's morpheme breakdown, each form in `writingSystem`.
     *
     * @returns A JSON string of the `CommandReply`: the changes it applied, with the pool buckets
     *   they touched.
     * @throws If the session is read-only or not open, or the edit is refused or fails (logged
     *   before rethrowing).
     */
    'interlinearizer.writeMorphemes': (
      args: import('interlinearizer').SessionEditArgs & {
        tokenRef: string;
        surfaceText: string;
        forms: string[];
        writingSystem: string;
      },
    ) => Promise<string>;

    /**
     * Removes a token's morpheme breakdown.
     *
     * @returns A JSON string of the `CommandReply`: the changes it applied, with the pool buckets
     *   they touched.
     * @throws If the session is read-only or not open, or the edit is refused or fails (logged
     *   before rethrowing).
     */
    'interlinearizer.deleteMorphemes': (
      args: import('interlinearizer').SessionEditArgs & {
        tokenRef: string;
      },
    ) => Promise<string>;

    /**
     * Glosses one morpheme of a token's breakdown in a session's analysis language; a blank value
     * clears the morpheme's gloss.
     *
     * @returns A JSON string of the `CommandReply`: the changes it applied, with the pool buckets
     *   they touched.
     * @throws If the session is read-only or not open, or the edit is refused or fails (logged
     *   before rethrowing).
     */
    'interlinearizer.writeMorphemeGloss': (
      args: import('interlinearizer').SessionEditArgs & {
        tokenRef: string;
        morphemeId: string;
        value: string;
      },
    ) => Promise<string>;

    /**
     * Gives up the place an analysis went stale at, leaving its other places alone.
     *
     * @returns A JSON string of the `CommandReply`: the changes it applied, with the pool buckets
     *   they touched.
     * @throws If the session is read-only or not open, or the edit is refused or fails (logged
     *   before rethrowing).
     */
    'interlinearizer.discardStaleAnalysis': (
      args: import('interlinearizer').SessionEditArgs & {
        analysisId: string;
        tokenRef: string;
      },
    ) => Promise<string>;

    /**
     * Moves an analysis from a place it went stale at onto a token, approving it there in place of
     * whatever that token held.
     *
     * @returns A JSON string of the `CommandReply`: the changes it applied, with the pool buckets
     *   they touched.
     * @throws If the session is read-only or not open, or the edit is refused or fails (logged
     *   before rethrowing).
     */
    'interlinearizer.reapplyStaleAnalysis': (
      args: import('interlinearizer').SessionEditArgs & {
        analysisId: string;
        staleTokenRef: string;
        tokenRef: string;
        surfaceText: string;
      },
    ) => Promise<string>;

    /**
     * Keeps a stale free translation as a claim about a segment's current text, approving it for
     * that segment.
     *
     * @returns A JSON string of the `CommandReply`: the changes it applied, with the pool buckets
     *   they touched.
     * @throws If the session is read-only or not open, or the edit is refused or fails (logged
     *   before rethrowing).
     */
    'interlinearizer.keepStaleFreeTranslation': (
      args: import('interlinearizer').SessionEditArgs & {
        analysisId: string;
        segmentId: string;
        surfaceText: string;
      },
    ) => Promise<string>;

    /**
     * Drops a stale free translation, even one whose verse the book no longer holds.
     *
     * @returns A JSON string of the `CommandReply`: the changes it applied, with the pool buckets
     *   they touched.
     * @throws If the session is read-only or not open, or the edit is refused or fails (logged
     *   before rethrowing).
     */
    'interlinearizer.discardStaleFreeTranslation': (
      args: import('interlinearizer').SessionEditArgs & {
        analysisId: string;
      },
    ) => Promise<string>;

    /**
     * Writes a token analysis's gloss in a session's analysis language, for every token linked to
     * it; a blank value clears it. An analysis left empty goes with its links. One made identical
     * to another payload is folded into that payload.
     *
     * @returns A JSON string of the `CommandReply`: the changes it applied, with the pool buckets
     *   they touched, and `outcome`: the `AnalysisEditOutcome` saying where the edit left its
     *   record.
     * @throws If the session is read-only or not open, or the edit is refused or fails (logged
     *   before rethrowing).
     */
    'interlinearizer.writeAnalysisGloss': (
      args: import('interlinearizer').SessionEditArgs & {
        analysisId: string;
        value: string;
      },
    ) => Promise<string>;

    /**
     * Clears the glosses of several token analyses in a session's analysis language, as a blank
     * `interlinearizer.writeAnalysisGloss` clears one.
     *
     * @returns A JSON string of the `CommandReply`, with `emptiedAnalysisIds`: the token analyses
     *   that the clear left empty, and so removed.
     * @throws If the session is read-only or not open, or the edit is refused or fails (logged
     *   before rethrowing).
     */
    'interlinearizer.clearAnalysisGlosses': (
      args: import('interlinearizer').SessionEditArgs & {
        analysisIds: string[];
      },
    ) => Promise<string>;

    /**
     * Re-splits a token analysis's breakdown into `forms`, for every token linked to it, and clears
     * its stale mark. A form the breakdown already carried keeps its morpheme. No forms removes the
     * breakdown.
     *
     * @returns A JSON string of the `CommandReply`: the changes it applied, with the pool buckets
     *   they touched, and `outcome`: the `AnalysisEditOutcome` saying where the edit left its
     *   record.
     * @throws If the session is read-only or not open, or the edit is refused or fails (logged
     *   before rethrowing).
     */
    'interlinearizer.writeAnalysisMorphemes': (
      args: import('interlinearizer').SessionEditArgs & {
        analysisId: string;
        forms: string[];
        writingSystem: string;
      },
    ) => Promise<string>;

    /**
     * Keeps a token analysis's stale breakdown as it stands, for every token linked to it. The undo
     * step is placed at `tokenRef` when given, and otherwise names the analysis's catalog row.
     *
     * @returns A JSON string of the `CommandReply`: the changes it applied, with the pool buckets
     *   they touched.
     * @throws If the session is read-only or not open, or the edit is refused or fails (logged
     *   before rethrowing).
     */
    'interlinearizer.confirmAnalysisMorphemes': (
      args: import('interlinearizer').SessionEditArgs & {
        analysisId: string;
        tokenRef?: string;
      },
    ) => Promise<string>;

    /**
     * Writes the gloss of one morpheme of a token analysis in a session's analysis language, for
     * every token linked to it; a blank value clears it.
     *
     * @returns A JSON string of the `CommandReply`: the changes it applied, with the pool buckets
     *   they touched, and `outcome`: the `AnalysisEditOutcome` saying where the edit left its
     *   record.
     * @throws If the session is read-only or not open, or the edit is refused or fails (logged
     *   before rethrowing).
     */
    'interlinearizer.writeAnalysisMorphemeGloss': (
      args: import('interlinearizer').SessionEditArgs & {
        analysisId: string;
        morphemeId: string;
        value: string;
      },
    ) => Promise<string>;

    /**
     * Links a token analysis to a lexicon sense, for every token linked to it, replacing any sense
     * it had. The typed gloss is untouched. An analysis made identical to another payload is folded
     * into that payload.
     *
     * @returns A JSON string of the `CommandReply`: the changes it applied, with the pool buckets
     *   they touched.
     * @throws If the session is read-only or not open, or the edit is refused or fails (logged
     *   before rethrowing).
     */
    'interlinearizer.linkAnalysisSense': (
      args: import('interlinearizer').SessionEditArgs & {
        analysisId: string;
        senseRef: import('interlinearizer').SenseRef;
      },
    ) => Promise<string>;

    /**
     * Drops a token analysis's lexicon sense link, for every token linked to it. A non-blank
     * `keepGloss` is first written as the gloss in the session's analysis language. An analysis
     * left empty goes with its links. One made identical to another payload is folded into that
     * payload. Nothing is applied when the analysis isn't stored or has no sense link.
     *
     * @returns A JSON string of the `CommandReply`: the changes it applied, with the pool buckets
     *   they touched.
     * @throws If the session is read-only or not open, or the edit is refused or fails (logged
     *   before rethrowing).
     */
    'interlinearizer.unlinkAnalysisSense': (
      args: import('interlinearizer').SessionEditArgs & {
        analysisId: string;
        keepGloss?: string;
      },
    ) => Promise<string>;

    /**
     * Links one morpheme of a token analysis to a lexicon sense, for every token linked to it. A
     * link to a different entry also drops the morpheme's allomorph and grammar references.
     *
     * @returns A JSON string of the `CommandReply`: the changes it applied, with the pool buckets
     *   they touched.
     * @throws If the session is read-only or not open, or the edit is refused or fails (logged
     *   before rethrowing).
     */
    'interlinearizer.linkAnalysisMorphemeSense': (
      args: import('interlinearizer').SessionEditArgs & {
        analysisId: string;
        morphemeId: string;
        entryRef: import('interlinearizer').EntryRef;
        senseRef: import('interlinearizer').SenseRef;
      },
    ) => Promise<string>;

    /**
     * Drops every lexicon reference of one morpheme of a token analysis, for every token linked to
     * it. A non-blank `keepGloss` is first written as the morpheme's gloss in the session's
     * analysis language. Nothing is applied when the morpheme isn't stored or has no sense link.
     *
     * @returns A JSON string of the `CommandReply`: the changes it applied, with the pool buckets
     *   they touched.
     * @throws If the session is read-only or not open, or the edit is refused or fails (logged
     *   before rethrowing).
     */
    'interlinearizer.unlinkAnalysisMorphemeSense': (
      args: import('interlinearizer').SessionEditArgs & {
        analysisId: string;
        morphemeId: string;
        keepGloss?: string;
      },
    ) => Promise<string>;

    /**
     * Writes a linked sense's gloss, as the caller resolved it, as the gloss of a token analysis in
     * the session's analysis language, replacing any typed gloss. The sense link stays.
     *
     * @returns A JSON string of the `CommandReply`: the changes it applied, with the pool buckets
     *   they touched.
     * @throws If `value` is blank, the session is read-only or not open, or the edit is refused or
     *   fails (logged before rethrowing).
     */
    'interlinearizer.adoptAnalysisSenseGloss': (
      args: import('interlinearizer').SessionEditArgs & {
        analysisId: string;
        value: string;
      },
    ) => Promise<string>;

    /**
     * Writes a linked sense's gloss, as the caller resolved it, as the gloss of one morpheme of a
     * token analysis in the session's analysis language, replacing any typed gloss. The sense link
     * stays.
     *
     * @returns A JSON string of the `CommandReply`: the changes it applied, with the pool buckets
     *   they touched.
     * @throws If `value` is blank, the session is read-only or not open, or the edit is refused or
     *   fails (logged before rethrowing).
     */
    'interlinearizer.adoptAnalysisMorphemeSenseGloss': (
      args: import('interlinearizer').SessionEditArgs & {
        analysisId: string;
        morphemeId: string;
        value: string;
      },
    ) => Promise<string>;

    /**
     * Removes token analyses with every token link to them.
     *
     * @returns A JSON string of the `CommandReply`: the changes it applied, with the pool buckets
     *   they touched.
     * @throws If the session is read-only or not open, or the edit is refused or fails (logged
     *   before rethrowing).
     */
    'interlinearizer.deleteAnalyses': (
      args: import('interlinearizer').SessionEditArgs & {
        analysisIds: string[];
      },
    ) => Promise<string>;

    /**
     * Folds token analyses into a survivor and writes the settled content onto it, in a session's
     * analysis language. The folded analyses' token links move to the survivor.
     *
     * @returns A JSON string of the `CommandReply`: the changes it applied, with the pool buckets
     *   they touched, and `outcome`: the `AnalysisEditOutcome` saying where the edit left its
     *   record.
     * @throws If the session is read-only or not open, or the edit is refused or fails (logged
     *   before rethrowing).
     */
    'interlinearizer.mergeAnalysesInto': (
      args: import('interlinearizer').SessionEditArgs & {
        survivorAnalysisId: string;
        mergedAnalysisIds: string[];
        content: import('interlinearizer').MergedContent;
      },
    ) => Promise<string>;

    /**
     * Adds an approved phrase occurrence over `tokens`, given in document order. It shares a
     * content-identical stored payload where one exists.
     *
     * @returns A JSON string of the `CommandReply`: the changes it applied, with the pool buckets
     *   they touched.
     * @throws If `tokens` is empty or not within one segment of the text, the project has no text
     *   for the first token's book, the session is read-only or not open, or the edit is refused or
     *   fails (logged before rethrowing).
     */
    'interlinearizer.createPhrase': (
      args: import('interlinearizer').SessionEditArgs & {
        tokens: import('interlinearizer').TokenSnapshot[];
      },
    ) => Promise<string>;

    /**
     * Gives a phrase occurrence a new token run, in document order, keeping its gloss. An empty run
     * removes the occurrence.
     *
     * @returns A JSON string of the `CommandReply`: the changes it applied, with the pool buckets
     *   they touched.
     * @throws If `tokens` is not within one segment of the text, the project has no text for the
     *   first token's book, the session is read-only or not open, or the edit is refused or fails
     *   (logged before rethrowing).
     */
    'interlinearizer.updatePhrase': (
      args: import('interlinearizer').SessionEditArgs & {
        phraseId: string;
        tokens: import('interlinearizer').TokenSnapshot[];
      },
    ) => Promise<string>;

    /**
     * Removes a phrase occurrence, with its payload unless another occurrence shares that payload.
     *
     * @returns A JSON string of the `CommandReply`: the changes it applied, with the pool buckets
     *   they touched.
     * @throws If the session is read-only or not open, or the edit is refused or fails (logged
     *   before rethrowing).
     */
    'interlinearizer.deletePhrase': (
      args: import('interlinearizer').SessionEditArgs & {
        phraseId: string;
      },
    ) => Promise<string>;

    /**
     * Merges a neighbor into a phrase occurrence as one edit. The target takes the merged token
     * run. The absorbed occurrence, when named, is removed.
     *
     * @returns A JSON string of the `CommandReply`: the changes it applied, with the pool buckets
     *   they touched.
     * @throws If `tokens` is empty or not within one segment of the text, the project has no text
     *   for the first token's book, the session is read-only or not open, or the edit is refused or
     *   fails (logged before rethrowing).
     */
    'interlinearizer.mergePhrases': (
      args: import('interlinearizer').SessionEditArgs & {
        /** The target occurrence's link ID. */
        targetPhraseId: string;
        /** In document order. */
        tokens: import('interlinearizer').TokenSnapshot[];
        /** The absorbed occurrence's link ID. Absent when the neighbor is a token in no phrase. */
        absorbedPhraseId?: string;
      },
    ) => Promise<string>;

    /**
     * Writes a phrase occurrence's gloss in a session's analysis language; a blank value clears it.
     *
     * @returns A JSON string of the `CommandReply`: the changes it applied, with the pool buckets
     *   they touched.
     * @throws If the session is read-only or not open, or the edit is refused or fails (logged
     *   before rethrowing).
     */
    'interlinearizer.writePhraseGloss': (
      args: import('interlinearizer').SessionEditArgs & {
        phraseId: string;
        value: string;
      },
    ) => Promise<string>;

    /**
     * Approves a phrase occurrence, unless any of its tokens is in an approved phrase.
     *
     * @returns A JSON string of the `CommandReply`: the changes it applied, with the pool buckets
     *   they touched.
     * @throws If the occurrence would be approved over tokens not within one segment of the text,
     *   the project has no text for their book, the session is read-only or not open, or the edit
     *   is refused or fails (logged before rethrowing).
     */
    'interlinearizer.approvePhrase': (
      args: import('interlinearizer').SessionEditArgs & {
        phraseId: string;
      },
    ) => Promise<string>;

    /**
     * Splits a phrase occurrence just after `splitAfterTokenRef`, in the document order of that
     * token's book as the session's source project holds it. A half left with a single token leaves
     * that token in no phrase.
     *
     * @returns A JSON string of the `CommandReply`: the changes it applied, with the pool buckets
     *   they touched.
     * @throws If the project has no text for the token's book, the session is read-only or not
     *   open, or the edit is refused or fails (logged before rethrowing).
     */
    'interlinearizer.splitPhrase': (
      args: import('interlinearizer').SessionEditArgs & {
        phraseId: string;
        splitAfterTokenRef: string;
      },
    ) => Promise<string>;

    /**
     * Writes a segment's free translation in a session's analysis language, refreshing the surface
     * text stored with it. A blank value clears the translation in that language. The translation's
     * record is removed once it holds nothing, unless another link names it. A write that leaves
     * the translation in that language as it was changes nothing, unless it adopts a stale
     * translation.
     *
     * A segment with no approved translation adopts the stale translation `adoptStaleAnalysisId`
     * names, approving it for the segment, so that the stale translation's other languages carry
     * over. Leave `adoptStaleAnalysisId` out when the value was typed over no stale translation.
     *
     * @returns A JSON string of the `CommandReply`: the changes it applied, with the pool buckets
     *   they touched.
     * @throws If the session is read-only or not open, or the edit is refused or fails (logged
     *   before rethrowing).
     */
    'interlinearizer.writeSegmentFreeTranslation': (
      args: import('interlinearizer').SessionEditArgs & {
        segmentId: string;
        surfaceText: string;
        value: string;
        adoptStaleAnalysisId?: string;
      },
    ) => Promise<string>;

    /**
     * Merges the segment beginning at `secondSegmentStartRef` into the one before it. A segment
     * with no verse text directly before it, such as the book's first or one after a heading, is
     * left as it is.
     *
     * The same edit re-anchors the book's analysis to the new segments. A free translation whose
     * segment changes goes stale.
     *
     * @returns A JSON string of the `CommandReply`: the changes it applied, with a scope record
     *   carrying the new boundaries when they change, and the pool buckets they touched.
     * @throws If the project has no text for the book of `secondSegmentStartRef`, the session is
     *   read-only or not open, or the edit fails (logged before rethrowing).
     */
    'interlinearizer.mergeSegments': (
      args: import('interlinearizer').SessionEditArgs & {
        secondSegmentStartRef: string;
      },
    ) => Promise<string>;

    /**
     * Splits a segment so a new one begins at `tokenRef`. Every approved phrase the new boundary
     * would cut is split first, in the same edit, so that no phrase spans two segments.
     *
     * The same edit re-anchors the book's analysis to the new segments. A free translation whose
     * segment changes goes stale.
     *
     * @returns A JSON string of the `CommandReply`: the changes it applied, with a scope record
     *   carrying the new boundaries when they change, and the pool buckets they touched.
     * @throws If the project has no text for the token's book, the session is read-only or not
     *   open, or the edit is refused or fails (logged before rethrowing).
     */
    'interlinearizer.splitSegment': (
      args: import('interlinearizer').SessionEditArgs & {
        tokenRef: string;
      },
    ) => Promise<string>;

    /**
     * Moves a segment boundary from `fromRef` to `toRef`, as pulling an edge token across a
     * boundary does. Every approved phrase a boundary before `toRef` would cut is split first, in
     * the same edit.
     *
     * The same edit re-anchors the book's analysis to the new segments. A free translation whose
     * segment changes goes stale.
     *
     * @returns A JSON string of the `CommandReply`: the changes it applied, with a scope record
     *   carrying the new boundaries when they change, and the pool buckets they touched.
     * @throws If the project has no text for the book of `toRef`, the session is read-only or not
     *   open, or the edit is refused or fails (logged before rethrowing).
     */
    'interlinearizer.moveBoundary': (
      args: import('interlinearizer').SessionEditArgs & {
        fromRef: string;
        toRef: string;
      },
    ) => Promise<string>;

    /**
     * Discards the unsaved changes to one book of a session's draft, restoring the book as the
     * draft's project holds it, or emptying the book when the draft has no project. A book whose
     * stored analysis could not be read keeps it. A draft saving to a project stays as saved or
     * unsaved as it was; one saving to none is marked unsaved when the discard changes anything.
     *
     * @returns A JSON string of the `CommandReply`, with `hasFreeTranslations`: whether any segment
     *   of the draft it leaves has a free translation.
     * @throws If the project the draft saves to cannot be read, the session is read-only or not
     *   open, or the edit is refused or fails (logged before rethrowing).
     */
    'interlinearizer.discardBook': (
      args: import('interlinearizer').SessionEditArgs & {
        bookCode: string;
      },
    ) => Promise<string>;

    /**
     * Discards every unsaved change to a session's draft, restoring what the draft's project holds,
     * or emptying the draft when it has no project. A book whose stored analysis could not be read
     * keeps it. The draft is marked saved.
     *
     * @returns A JSON string of the `CommandReply`, with `hasFreeTranslations`: whether any segment
     *   of the draft it leaves has a free translation.
     * @throws If the project the draft saves to cannot be read, the session is read-only or not
     *   open, or the edit is refused or fails (logged before rethrowing).
     */
    'interlinearizer.discardAll': (
      args: import('interlinearizer').SessionEditArgs,
    ) => Promise<string>;

    /**
     * Gives a session's draft new analysis languages, primary first, as one undoable step that
     * leaves the draft unsaved. With `retag`, the step also moves the glosses and free translations
     * under `retag.from` to `retag.to`; one that already has different text there stays where it
     * is. With `deleteTextOf`, it deletes the glosses and free translations under that tag instead.
     * Without either, `show` records the language the requesting view showed before and after, so
     * undo and redo show each again.
     *
     * @returns A JSON string of the `CommandReply`, with `glossRetag` (how many glosses and free
     *   translations moved and how many were skipped) when `retag` was given, and `deletedText`
     *   (how many glosses and free translations were deleted) when `deleteTextOf` was.
     * @throws If the languages are empty, `retag` moves a tag to itself, both `retag` and
     *   `deleteTextOf` are given, a move or deletion is asked while a book of the draft can't be
     *   read, the session is read-only or not open, or the edit is refused or fails (logged before
     *   rethrowing).
     */
    'interlinearizer.changeAnalysisLanguages': (
      args: import('interlinearizer').SessionEditArgs & {
        analysisLanguages: string[];
        retag?: { from: string; to: string };
        deleteTextOf?: string;
        show?: { from: string; to: string };
      },
    ) => Promise<string>;

    /**
     * Counts the glosses and free translations of a session's draft under each language tag that
     * has any. A book whose stored analysis can't be read counts as having none.
     *
     * @returns A JSON string of the counts, keyed by tag.
     * @throws If the session is not open, or its draft can't be read (logged before rethrowing).
     */
    'interlinearizer.countLanguageText': (
      args: import('interlinearizer').SessionCommandArgs,
    ) => Promise<string>;

    /**
     * Names the token analyses a command would remove from a session's draft, applying nothing.
     *
     * @returns A JSON string of the ids; `"[]"` when it would remove none.
     * @throws If the session is not open, the request names an intent it can't preview, or staging
     *   the command fails (logged before rethrowing).
     */
    'interlinearizer.previewRemovals': (
      args: import('interlinearizer').SessionCommandArgs & {
        request: import('interlinearizer').RemovalPreviewRequest;
      },
    ) => Promise<string>;

    /**
     * Reads what a breakdown edit at a token would do to the payload that the token approves,
     * applying nothing.
     *
     * @returns A JSON string of the `BreakdownPreview`.
     * @throws If the session is not open or its analysis cannot be read (logged before rethrowing).
     */
    'interlinearizer.previewBreakdownEdit': (
      args: import('interlinearizer').SessionCommandArgs & { tokenRef: string },
    ) => Promise<string>;

    /**
     * Serves a page of a session's concordance rows within the request's scope, in the order that
     * it asks for and narrowed by its search and filters. Or serves a page of one form's
     * occurrences within the scope, or the form's row there wherever it ranks if the request's
     * search and filters keep it. Each is joined to the approved analyses. Or serves the sections
     * of one book.
     *
     * @returns A JSON string of the `ConcordancePage`, of the `ConcordanceOccurrencePage` when the
     *   request asks for a form's occurrences, of the `ConcordanceRowAnswer` when it asks for a
     *   form's row, or of the book's `SectionRange[]` when it asks for a book's sections; `"null"`
     *   until the whole text has been read, and, for a segment scope, while that read lags an edit
     *   to the scope's book.
     * @throws If the request's scope is unknown, or a page request's offset or count is not a
     *   non-negative integer or its sort is unknown (logged before rethrowing).
     * @throws If a page or row request's search names an unknown field, or the request's filters
     *   name an unknown status or an occurrence bound that is not a non-negative integer (logged
     *   before rethrowing).
     * @throws If the session is not open, or its analysis or its source's language tag cannot be
     *   read (logged before rethrowing).
     * @throws If the book of a segment scope cannot be read or tokenized (logged before
     *   rethrowing).
     */
    'interlinearizer.getConcordance': (
      args: import('interlinearizer').SessionCommandArgs & {
        request: import('../services/sessionConcordanceHandlers').ConcordanceRequest;
      },
    ) => Promise<string>;

    /**
     * Serves one page of a session's analysis catalog, its usages placed among the current book's
     * headings, or among none when that book cannot be read.
     *
     * @returns A JSON string of the `CatalogPage`, each row's books listed.
     * @throws If the session is not open or its analysis cannot be read (logged before rethrowing).
     */
    'interlinearizer.getCatalogRows': (
      args: import('interlinearizer').SessionCommandArgs & {
        request: import('../services/sessionCatalogHandlers').CatalogRowsRequest;
      },
    ) => Promise<string>;

    /**
     * Finds where in a page request's listing of a session's analysis catalog each kept analysis
     * sits: those of `analysisIds`, or every kept one when `analysisIds` is absent or `null`.
     *
     * @returns A JSON string of `[analysisId, index]` pairs in listing order, leaving out an
     *   analysis the request does not keep.
     * @throws If the session is not open or its analysis cannot be read (logged before rethrowing).
     */
    'interlinearizer.locateCatalogRows': (
      args: import('interlinearizer').SessionCommandArgs & {
        request: Omit<
          import('../services/sessionCatalogHandlers').CatalogRowsRequest,
          'offset' | 'count'
        >;
        analysisIds?: readonly string[] | null;
      },
    ) => Promise<string>;

    /**
     * Summarizes the selected analyses of a session's draft for a bulk action over them. It takes
     * only those kept by the listing that `request` asks for, in listing order. A tie in use for
     * the merge's survivor goes to the analysis listed first.
     *
     * @returns A JSON string of the `SelectionSummary`.
     * @throws If the session is not open or its analysis cannot be read (logged before rethrowing).
     */
    'interlinearizer.getSelectionSummary': (
      args: import('interlinearizer').SessionCommandArgs & {
        request: Omit<
          import('../services/sessionCatalogHandlers').CatalogRowsRequest,
          'offset' | 'count'
        >;
        analysisIds: readonly string[];
      },
    ) => Promise<string>;

    /**
     * Counts the distinct tokens in a session's draft that approve any of the analyses.
     *
     * @throws If the session is not open or its analysis cannot be read (logged before rethrowing).
     */
    'interlinearizer.countUsages': (
      args: import('interlinearizer').SessionCommandArgs & { analysisIds: readonly string[] },
    ) => Promise<number>;

    /**
     * Serves the catalog rows of the analyses in a session's draft that `analysisIds` names, in
     * that order, leaving out unstored ids.
     *
     * @returns A JSON string of the rows, each row's books listed.
     * @throws If the session is not open or its analysis cannot be read (logged before rethrowing).
     */
    'interlinearizer.getCatalogRowsByIds': (
      args: import('interlinearizer').SessionCommandArgs & {
        currentBook: string;
        analysisIds: readonly string[];
      },
    ) => Promise<string>;

    /**
     * Serves the first `usageCount` places that an analysis in a session's draft is applied at, and
     * every place it went stale at. A catalog row carries only the first few of each.
     *
     * @returns A JSON string of the `CatalogPlaces`; `"null"` when no analysis carries the id.
     * @throws If the session is not open or its analysis cannot be read (logged before rethrowing).
     */
    'interlinearizer.getCatalogPlaces': (
      args: import('interlinearizer').SessionCommandArgs & {
        currentBook: string;
        analysisId: string;
        usageCount: number;
      },
    ) => Promise<string>;

    /**
     * Serves the catalog rows in a session's draft sharing the analysis's normalized surface form,
     * the analysis's own among them, most used first.
     *
     * @returns A JSON string of the rows, each row's books listed; `"[]"` when no analysis carries
     *   the id.
     * @throws If the session is not open or its analysis cannot be read (logged before rethrowing).
     */
    'interlinearizer.getHomographRows': (
      args: import('interlinearizer').SessionCommandArgs & {
        currentBook: string;
        analysisId: string;
      },
    ) => Promise<string>;

    /**
     * Reports what deleting a token analysis in a session's draft would do to the tokens that
     * approve it, whichever book they sit in. An outcome that depends on a token whose book cannot
     * be read is `uncertain`.
     *
     * @returns A JSON string of the `AnalysisDeletionOutcome`; `"null"` when no analysis carries
     *   the id.
     * @throws If the session is not open or its analysis cannot be read (logged before rethrowing).
     */
    'interlinearizer.previewDeletion': (
      args: import('interlinearizer').SessionCommandArgs & { analysisId: string },
    ) => Promise<string>;

    /**
     * Served by the interlinearizer's C# host rather than the extension, to show the two can talk.
     *
     * @returns The message, echoed back, with the .NET runtime version and process id that
     *   answered.
     */
    'interlinearizer.csharpPing': (
      message: string,
    ) => Promise<{ message: string; runtimeVersion: string; processId: number }>;

    /**
     * Turns on or off opening interlinear projects other than Paratext 9 imports on the C# store,
     * for sessions opened from now on. A session there edits the project itself rather than a
     * draft. The choice is stored, so it outlasts a restart. On until turned off.
     *
     * For testing only. Issue #952 removes this command.
     *
     * @throws If storing the choice fails; the choice then stays as it was.
     */
    'interlinearizer.setCSharpStore': (on: boolean) => Promise<void>;

    /**
     * Whether sessions opened from now on edit their interlinear project on the C# store, unless it
     * is a Paratext 9 import. Answers even while no session is open.
     */
    'interlinearizer.projectsOpenOnCSharpStore': () => Promise<boolean>;

    /**
     * Turns the extension host's timing entries on or off, discarding any it holds. Off until
     * turned on.
     */
    'interlinearizer.setPerfMarks': (enabled: boolean) => Promise<void>;

    /**
     * Turns on or off skipping the whole-text read that a session starts once a feature needs the
     * whole text, so the harness can time the view without it. While on, a session's
     * `getTextReadStatus` reports a read that never finishes. Off until turned on.
     */
    'interlinearizer.setSkipSessionReads': (skip: boolean) => Promise<void>;

    /**
     * Names the session open on `sourceProjectId`, so the performance harness can address the
     * view's session.
     *
     * @returns The session id, or `undefined` when the source has no session open.
     */
    'interlinearizer.sessionIdFor': (sourceProjectId: string) => Promise<string | undefined>;

    /**
     * Takes the timing entries the extension host recorded since the last reading.
     *
     * @returns A JSON string of `{ entries, pid }`, `pid` being the host's process id, or
     *   `undefined` while the host's timing entries are off.
     */
    'interlinearizer.readPerf': () => Promise<string | undefined>;

    /**
     * Updates the metadata of an existing interlinearizer project, and of any copy the C# host
     * holds while the store is on or a session edits the project there. A failure to update the
     * host's copy is only logged. Logs any other failure and sends an error notification before
     * rethrowing, so callers need not send a second one.
     *
     * @param interlinearProjectId - UUID of the interlinearizer project to update.
     * @param name - New user-facing name; omit or pass `undefined` to clear.
     * @param description - New user-facing description; omit or pass `undefined` to clear.
     * @param targetProjectId - New target-project ID; omit or pass `undefined` to clear (removes
     *   the target-side text binding).
     * @returns The updated project's `InterlinearProjectSummary` as a JSON string, or `undefined`
     *   if no project with that ID exists.
     * @throws If storage fails.
     * @throws If Send/Receive blocks edits on the project's source.
     */
    'interlinearizer.updateProjectMetadata': (
      interlinearProjectId: string,
      name: string | undefined,
      description: string | undefined,
      targetProjectId?: string,
    ) => Promise<string | undefined>;

    /**
     * Imports the source project's Paratext 9 interlinear data, serving both first import and sync:
     * creates the source's single frozen import project, or replaces its content wholesale when one
     * exists. When nothing converts and an earlier import exists, the stored import is kept
     * unchanged. A first import that converts nothing creates no project; it sends an error
     * notification but still returns, so the caller can name the files that it left out.
     *
     * @param sourceProjectId - Platform.Bible project ID whose Paratext 9 interlinear files to
     *   import.
     * @returns A JSON string of `{ outcome, projectId?, staleReason?, filesTooLargeToRead?,
     *   filesPt9NeverLoads?, report?, summary? }`:
     *
     *   - `imported`: the conversion was persisted; `projectId`, `report`, and `summary` are present.
     *   - `staleKept`: the earlier import was kept; `projectId` and `staleReason` are present, plus
     *       whichever file lists name what was left out.
     *   - `notConverted`: a first import converted no gloss language and created nothing; only the file
     *       lists are present.
     *
     * @throws If no earlier import exists and the source has no Paratext 9 interlinear data or none
     *   small enough to read, if a file fails to parse, or if persistence fails. The error is
     *   logged and an error notification is sent before rethrowing so callers do not need to send a
     *   second notification.
     */
    'interlinearizer.importPt9Project': (sourceProjectId: string) => Promise<string>;

    /**
     * Creates an editable project from a Paratext 9 import: a new project carrying the import's
     * analysis verbatim and no import provenance, so it never syncs and is edited like any other
     * project. The import itself is untouched.
     *
     * @param interlinearProjectId - UUID of the Paratext 9 import to copy.
     * @param name - User-facing name for the copy, chosen in the copy dialog.
     * @param description - Optional user-facing description for the copy.
     * @returns The copy's `InterlinearProjectSummary` as a JSON string.
     * @throws If the project does not exist or is not a Paratext 9 import, or if storage fails. The
     *   error is logged and an error notification is sent before rethrowing so callers do not need
     *   to send a second notification.
     */
    'interlinearizer.createEditableCopy': (
      interlinearProjectId: string,
      name: string,
      description?: string,
    ) => Promise<string>;
  }
}

/**
 * Interlinearizer Interlinear Model
 *
 * A representation for interlinear data that should cover import from LCM (FieldWorks), Paratext 9,
 * and BT Extension and support the new interlinearizer.
 *
 * Shape at a glance:
 *
 *     InterlinearProject
 *       ├─ sourceProjectId
 *       ├─ targetProjectId?  — absent for analysis-only projects (LCM, PT9)
 *       ├─ analysisLanguages : string[]
 *       ├─ analysis : TextAnalysis
 *       └─ links?   : AlignmentLink[]
 *
 *     TextAnalysis
 *       ├─ segmentAnalyses      : SegmentAnalysis[]
 *       ├─ segmentAnalysisLinks : SegmentAnalysisLink[]
 *       ├─ tokenAnalyses        : TokenAnalysis[]
 *       ├─ tokenAnalysisLinks   : TokenAnalysisLink[]
 *       ├─ phraseAnalyses       : PhraseAnalysis[]
 *       └─ phraseAnalysisLinks  : PhraseAnalysisLink[]
 *
 * The analysis layer is **flat**, not a mirror of the text layer's book / segment nesting. Analysis
 * payloads (`SegmentAnalysis`, `TokenAnalysis`, `PhraseAnalysis`) are stored separately from their
 * text-layer attachments. Link records (`segmentAnalysisLinks`, `tokenAnalysisLinks`,
 * `phraseAnalysisLinks`) connect each analysis id to one segment or one/many tokens. Consumers
 * index links by segment/token ids at load time to render a segment at a time.
 *
 * Lexical information (entries, senses, allomorphs, grammar / MSA, ...) is **not** stored in this
 * model. It lives in a lexicon, the Lexicon extension (`lexicon`) among them; this model references
 * it via `EntryRef` / `SenseRef` / `AllomorphRef` / `GrammarRef`, each of which names the authority
 * whose id space its ids belong to.
 *
 * Where the Lexicon extension does not yet surface a referenced type or provide a lookup method
 * (see the per-ref "Current Lexicon gap" notes below), this model is the standard and the extension
 * is expected to add what's missing. Summary of gaps:
 *
 * - `IMoForm` (allomorph) is not exported; no allomorph service.
 * - `IMoMorphSynAnalysis` (MSA) is not exported; no MSA service.
 *
 * Punctuation tokens are first-class citizens of the text layer; they are stored in
 * `Segment.tokens` so the baseline text can be reconstructed faithfully. They are simply omitted
 * from the analysis layer's `tokenAnalyses` (rather than stored there with empty analyses).
 *
 * Staleness detection: `AlignmentEndpoint` records carry a token snapshot via `token.surfaceText`.
 * When the baseline changes, consumers compare the snapshot against the current `Token.surfaceText`
 * and flip `status` to `'stale'` on mismatch to prompt re-review.
 */
declare module 'interlinearizer' {
  // ---------------------------------------------------------------------------
  // Enums
  // ---------------------------------------------------------------------------

  /** Whether a token holds a word or punctuation. */
  export type TokenType = 'word' | 'punctuation';

  /**
   * Confidence level of an analysis.
   *
   * - `high` — human-created or human-confirmed
   * - `medium` — tool-assisted, reasonably confident
   * - `low` — tool-assisted, low certainty
   * - `guess` — unreviewed machine suggestion
   */
  export type Confidence = 'high' | 'medium' | 'low' | 'guess';

  /**
   * Lifecycle status of a token analysis, phrase, or alignment link.
   *
   * - `approved` — human-confirmed
   * - `suggested` — machine-generated or unreviewed
   * - `candidate` — proposed but not yet reviewed
   * - `rejected` — explicitly rejected by a human
   * - `stale` — the underlying token text has changed since this record was created; the record needs
   *   human review. Set by drift-detection logic comparing stored `TokenSnapshot.surfaceText`
   *   values against the current `Token.surfaceText`.
   */
  export type AssignmentStatus = 'approved' | 'suggested' | 'candidate' | 'rejected' | 'stale';

  // ---------------------------------------------------------------------------
  // Shared primitives
  // ---------------------------------------------------------------------------

  /**
   * A string value keyed by BCP 47 writing-system tag (e.g. `"en"`, `"fr"`, `"kmr-Latn"`). Keys
   * follow the IETF BCP 47 standard (language, optional script and region components). Consumers
   * should treat missing keys as "no value in that language" rather than an error.
   */
  export type MultiString = Record<string, string>;

  /**
   * A verse-level scripture reference that may optionally be anchored to a character position
   * within the verse's baseline text. When `charIndex` is absent the reference is verse-level
   * only.
   */
  export interface ScriptureRef {
    /** 3-letter SIL book code (e.g. `"GEN"`). */
    book: string;
    /** 1-based chapter number. */
    chapter: number;
    /**
     * Verse number. Normally 1-based; `0` denotes a chapter's verse-0 content (a Psalm
     * superscription / descriptive title that precedes verse 1), which the parser captures as its
     * own segment.
     */
    verse: number;
    /**
     * Zero-based offset within the verse's baseline text, in UTF-16 code units. Absent when the
     * reference is verse-level only (i.e. not anchored to a specific character position).
     */
    charIndex?: number;
  }

  // ---------------------------------------------------------------------------
  // Lexicon references
  // ---------------------------------------------------------------------------

  /**
   * Labels an **authority**: the id space a lexicon's ids belong to.
   *
   * An authority is who minted an id, not who can resolve it. Two lexicons that mint ids in the
   * same form are still separate authorities, and an id means nothing outside the one that minted
   * it.
   *
   * This model defines no authority values; whatever mints an id labels its own id space. Labels
   * follow Scripture Burrito's `idAuthorityLabel` lexis (`^[a-z][a-z0-9-]*[a-z0-9]$`) by
   * convention; nothing validates them.
   */
  export type LexiconAuthority = string;

  /**
   * Links an analysis to one item in a lexicon.
   *
   * A ref is **foreign** when no registered resolver declares its authority. A foreign ref:
   *
   * - Is never resolved, and never passed to a resolver.
   * - Is never dropped; it survives reads, writes, and saves unchanged.
   * - Renders as the stored free-form gloss instead.
   *
   * A ref whose authority _is_ declared goes to that resolver even when its `projectId` names a
   * project that is not open; that lookup simply misses.
   */
  export interface LexiconRef {
    authority: LexiconAuthority;

    /**
     * The lexicon project these ids belong to, in whatever form `authority` uses for project ids.
     *
     * It names a lexicon, not the text under analysis. An authority whose lexicon lives in a
     * Paratext project may well use a Paratext project id here, even the analyzed project's own.
     *
     * Omit only for an authority whose lexicon is not divided into projects, such as a lexicon held
     * inside an extension. Anywhere else a ref without a project id is malformed, not a cue to fall
     * back on whichever project is open.
     */
    projectId?: string;
  }

  /**
   * Reference to a lexicon entry (an `IEntry` when the authority is the Lexicon extension).
   *
   * Resolving a ref whose authority is the Lexicon extension requires its entry service, registered
   * as the `lexicon.entryService` network object.
   */
  export interface EntryRef extends LexiconRef {
    /** `IEntry.id` (GUID). */
    entryId: string;
  }

  /**
   * Reference to a lexicon sense (an `ISense` when the authority is the Lexicon extension).
   *
   * A sense id names the sense itself rather than a position in its entry, so a ref survives the
   * sense moving to a different entry.
   */
  export interface SenseRef extends LexiconRef {
    /** `ISense.id` (GUID). */
    senseId: string;
  }

  /**
   * Reference to a specific allomorph on a lexicon entry (an `IMoForm` on an `IEntry` when the
   * authority is the Lexicon extension).
   *
   * Allomorphs are surface variants of a lexical form (e.g. the English plural `-es` vs. `-s`).
   *
   * **Current Lexicon gaps:**
   *
   * - `IMoForm` is not exported from the Lexicon extension's public types; there is no typed surface
   *   for allomorphs. Detail can only be inferred indirectly via `IEntry.lexemeForm` and
   *   `IEntry.components`.
   * - `IEntryService` exposes no allomorph methods.
   *
   * The extension is expected to surface `IMoForm` and add a `getAllomorph(projectId, allomorphId)`
   * method (or equivalent) so `AllomorphRef` can be resolved directly.
   */
  export interface AllomorphRef extends LexiconRef {
    /** `IMoForm.id` (GUID). */
    allomorphId: string;
  }

  /**
   * Reference to a morphosyntactic analysis (MSA) in a lexicon (an `IMoMorphSynAnalysis` when the
   * authority is the Lexicon extension).
   *
   * An MSA ties grammatical information (part of speech, inflection class, stem features) to a
   * specific (entry x sense x allomorph) usage.
   *
   * **Current Lexicon gaps:**
   *
   * - `IMoMorphSynAnalysis` is not exported from the Lexicon extension's public types; there is no
   *   typed surface for MSAs at all.
   * - `IEntryService` exposes no MSA methods.
   *
   * The interlinear model is the standard that requires this surface; the extension is expected to
   * add `IMoMorphSynAnalysis` and a `getMsa(projectId, msaId)` method (or equivalent) so
   * `GrammarRef` can be resolved.
   */
  export interface GrammarRef extends LexiconRef {
    /** `IMoMorphSynAnalysis.id` (GUID). */
    msaId: string;
  }

  // ---------------------------------------------------------------------------
  // §1 Text layer — Book, Segment, Token
  // ---------------------------------------------------------------------------

  /**
   * One book of scripture (or other text unit).
   *
   * `textVersion` is a hash or version stamp of the book's baseline content at analysis time — used
   * to detect when the underlying text has changed and analyses may be stale.
   *
   * Source-system mapping:
   *
   * - LCM: `IScrBook`. `bookRef` = `IScrBook.BookId` (3-letter SIL code from `CanonicalNum`).
   *   `textVersion` from `IScrBook.ImportedCheckSum` or a hash of paragraph contents.
   * - Paratext: book-level data in `InterlinearData` (one file per book per language, merged).
   *   `textVersion` derived from `VerseData.Hash` values across the book's verses.
   * - BT Extension: one book within a `Translation`. `textVersion` not natively tracked; synthesized
   *   from token checksums at import time.
   */
  export interface Book {
    /** Unique identifier for this book; typically equal to `bookRef`. */
    id: string;

    /** Book identifier (e.g. `"GEN"`, `"MAT"`). */
    bookRef: string;

    /**
     * Opaque version stamp of the book's baseline content at analysis time. In the current
     * implementation this is an FNV-1a 32-bit hex hash of the serialized USJ content (e.g.
     * `"a3f2c1b0"`). Consumers must treat it as an opaque string and compare only for equality — a
     * change in value means the baseline has changed and analyses may be stale.
     */
    textVersion: string;

    /** Ordered segments that compose this book. */
    segments: Segment[];

    /**
     * SIDs of verse markers the source repeated, which are skipped rather than segmented because
     * the SID is the segment identity analyses join on. Empty for a well-formed book; when
     * non-empty, the book is missing those markers' text and any heading within it.
     */
    duplicateVerseIds: string[];

    /**
     * SIDs of verse markers that name no verse. The markers are skipped because there is no verse
     * to segment them as. A `\v` with no number gives such a SID, e.g. `"1SA 9:"`.
     *
     * Empty for a well-formed book. When non-empty, the book is missing those markers' text and any
     * heading within it. Paratext likewise assigns that text to no verse.
     */
    invalidVerseIds: string[];

    /**
     * Paragraphs ahead of the first chapter or verse — the identification line, headers, titles,
     * and introduction — in document order. They are kept so that analyses other tools made of that
     * text can be placed. A header, title, or introduction paragraph is also a heading segment,
     * named by its `segmentId`. Absent when the book has none.
     */
    frontMatter?: FrontMatterParagraph[];
  }

  /**
   * `T` with every field at every depth readonly, arrays and tuples included. For plain data only:
   * functions lose their call signatures, and a `Map` or `Set` stays mutable through its methods.
   */
  export type DeepReadonly<T> = T extends object
    ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
    : T;

  /** A {@link Book} that is shared with its other holders, so nothing in it may be changed. */
  export type ReadonlyBook = DeepReadonly<Book>;

  /** A {@link Segment} of a {@link ReadonlyBook}. */
  export type ReadonlySegment = DeepReadonly<Segment>;

  /** A {@link Token} of a {@link ReadonlyBook}. */
  export type ReadonlyToken = DeepReadonly<Token>;

  /** A paragraph ahead of a book's first chapter, tokenized apart from the text layer. */
  export interface FrontMatterParagraph {
    /** USFM marker of the paragraph, e.g. `"mt1"`, or `"id"` for the identification line. */
    marker: string;

    /**
     * Plain text of the paragraph, note content included. The identification line's text leads with
     * its book code.
     */
    baselineText: string;

    /** Tokens of `baselineText`, their refs unique within the book but never linked to. */
    tokens: Token[];

    /**
     * Id of the heading segment holding the paragraph's text, absent for the identification line,
     * remarks, and other paragraphs no one glosses.
     */
    segmentId?: string;
  }

  /**
   * A range of text within a book — a sentence, clause, or verse — which contains an ordered
   * sequence of tokens.
   *
   * Source-system mapping:
   *
   * - LCM: `ISegment` owned by `IScrTxtPara` within `IScrSection`. `startRef` / `endRef` derived from
   *   `IScrSection.VerseRefStart` (BBCCCVVV) plus `ISegment.BeginOffset` / `EndOffset`.
   *   `baselineText` = `ISegment.BaselineText`.
   * - Paratext: a verse (`VerseRef`) within `VerseData`. `startRef` / `endRef` derived from the verse
   *   reference (with optional character offsets). `baselineText` is the verse USFM content.
   * - BT Extension: a `Verse` (BCV identifier). `baselineText` reconstructed from `Token.before` +
   *   `Token.text` + `Token.after`.
   */
  export interface Segment {
    /**
     * Stable identifier for this segment, unique within the owning `InterlinearProject`. In
     * practice the id is project-wide unique because it is set to the verse SID (e.g. `"GEN 1:1"`),
     * for a heading to its verse's SID plus the heading's marker (e.g. `"GEN 1:1/s1"`), suffixed
     * with an ordinal when that verse repeats the marker (e.g. `"GEN 1:1/s1#2"`), and for verse
     * text resuming after a mid-verse heading to its first token's ref (e.g. `"GEN 1:1:19"`). Used
     * as the segment-side key by `SegmentAnalysisLink.segmentId`.
     */
    id: string;

    /**
     * Inclusive start of the text range. `charIndex` is set when a sub-verse offset, in UTF-16 code
     * units, is known. A heading's start is the verse it falls within, at the heading's place in
     * that verse's baseline text.
     */
    startRef: ScriptureRef;

    /**
     * Inclusive end of the text range. `charIndex` is set when a sub-verse offset, in UTF-16 code
     * units, is known.
     */
    endRef: ScriptureRef;

    /**
     * Token character offsets (`Token.charStart` / `Token.charEnd`) are expressed relative to this
     * string, so it must be present for the text layer to be interpretable, particularly for
     * scriptio continua scripts where token boundaries are not derivable from whitespace.
     */
    baselineText: string;

    /**
     * Ordered tokens in this segment — both words **and** punctuation. Punctuation tokens are
     * stored here (in the text layer) alongside word tokens so the baseline text can be
     * reconstructed faithfully; they are only omitted from the analysis layer (see
     * `TextAnalysis.tokenAnalyses`).
     */
    tokens: Token[];

    /**
     * Where each source verse begins within `baselineText`, in document order, for rendering inline
     * verse-number superscripts. One entry per verse the segment contains, each `charStart`
     * pointing at that verse's first character. A split segment's continuation piece carries one
     * entry at `charStart: 0` flagged `isContinuation`. Empty for a heading.
     */
    verseStarts: VerseStart[];

    /**
     * Present when the segment holds a heading paragraph rather than verse text. A heading stands
     * alone: it is never merged with or split like verse text.
     */
    heading?: SegmentHeading;
  }

  /** Identifies the heading paragraph a {@link Segment} holds. */
  export interface SegmentHeading {
    /** USFM marker of the heading paragraph, e.g. `"s1"`, `"ms"`, `"r"`, `"mt1"`, `"ip"`. */
    marker: string;

    /**
     * SID of the verse the heading falls within: the verse before it, or `"<book> <chapter>:0"` for
     * a heading ahead of a chapter's first verse. A header, title, or introduction paragraph ahead
     * of the first chapter falls within `"<book> 1:0"`. Paratext files the heading's interlinear
     * data under this verse.
     */
    verseId: string;

    /**
     * Verbatim label of the verse marker the heading falls within, as {@link VerseStart.number}
     * carries it: a bridge filed under its first verse's SID still names the whole range.
     */
    verseNumber: string;
  }

  /**
   * The start of one source verse within a {@link Segment}'s `baselineText`, used to render the
   * inline verse-number superscript at that position.
   */
  export interface VerseStart {
    /**
     * Zero-based offset of this verse's first character within the owning `Segment.baselineText`,
     * in UTF-16 code units.
     */
    charStart: number;

    /**
     * Verbatim verse-label string to render as the superscript (e.g. `"1"`, or a range like
     * `"3-4"`), taken from the USJ verse marker's `number` attribute (sid-derived when absent;
     * `"0"` for a verse-0 superscription). Chapter qualification (`chapter:` prefix at a chapter
     * transition) is applied by the renderer, not stored here.
     */
    number: string;

    /**
     * 1-based chapter this verse belongs to. Carried explicitly so the renderer can decide chapter
     * qualification without parsing the ref of the token at `charStart`, which may not exist (empty
     * verse) or may be the wrong token (verse baseline begins with whitespace).
     */
    chapter: number;

    /**
     * `true` when this verse begins in a previous segment and merely continues into this one — the
     * leading verse start of a split's continuation piece. Such an entry keeps the segment
     * "containing" the verse for navigation and highlight but renders no superscript (the number
     * already showed at the true start). Absent (falsy) for a genuine verse start.
     */
    isContinuation?: boolean;
  }

  /**
   * A single word or punctuation unit at a specific position in the baseline text. Tokens carry no
   * linguistic analysis — that lives in the parallel `TokenAnalysis` within the analysis layer.
   *
   * `charStart` and `charEnd` are essential for scriptio continua scripts (Chinese, Thai, Tibetan,
   * Lao, Burmese, …) where word boundaries are not marked by whitespace and the tokenization
   * decision is itself a linguistic artifact that must be preserved. For whitespace-delimited
   * scripts the fields are still required: they allow faithful reconstruction and precise drift
   * detection when the baseline changes without relying on surface-text scanning.
   *
   * Invariant: `Segment.baselineText.slice(charStart, charEnd) === surfaceText`.
   *
   * Source-system mapping:
   *
   * - LCM: the `ITsString` span at an `ISegment.AnalysesRS` index. `type` = `word` when the analysis
   *   references `IWfiWordform` / `IWfiAnalysis` / `IWfiGloss`, `punctuation` when it references
   *   `IPunctuationForm`. `charStart` / `charEnd` derived from the run boundaries of the
   *   `ITsString` within `ISegment.BaselineText`.
   * - Paratext: a `ClusterData` entry (`type = word`) or a `PunctuationData` entry (`type =
   *   punctuation`) within `VerseData`. `surfaceText` = the text span identified by
   *   `ClusterData.TextRange` / `PunctuationData.TextRange`. `charStart` / `charEnd` derived from
   *   `TextRange`, offset by the segment's start position within the verse baseline.
   * - BT Extension: a `Token` (API) / `Instance` (DB). `surfaceText` = `Token.text` /
   *   `Instance.instanceText`. `type` is always `word` — BT Extension does not model punctuation
   *   tokens. `charStart` / `charEnd` reconstructed from the cumulative lengths of preceding
   *   tokens' `before` + `text` + `after` spans; not natively stored as a character offset.
   */
  export interface Token {
    /**
     * Stable identifier for this token, unique within the owning `InterlinearProject`. In practice
     * the ref is project-wide unique because it embeds the verse SID and the token's character
     * offset (e.g. `"GEN 1:1:0"` for the first token in Genesis 1:1). Used as the token-side key by
     * `TokenAnalysisLink.token.tokenRef`, `PhraseAnalysisLink.tokens[*].tokenRef`, and
     * `AlignmentEndpoint.token.tokenRef`.
     */
    ref: string;

    /** The token's text as it appears in the baseline. */
    surfaceText: string;

    /** BCP 47 writing-system tag for `surfaceText`. */
    writingSystem: string;

    /**
     * Whether this token is a word or punctuation. This is a text-layer classification only — it
     * describes what the token looks like in the baseline, not how it is analyzed. Linguistic
     * analysis (POS, morphemes, glosses) lives in the parallel `TokenAnalysis` in the analysis
     * layer. Punctuation tokens typically have no corresponding `TokenAnalysis`.
     */
    type: TokenType;

    /**
     * Zero-based start offset of this token within the owning `Segment.baselineText`, in UTF-16
     * code units — a plain JavaScript string index, neither a code-point nor a grapheme-cluster
     * count, so an astral-plane character spans two units and a combining mark is indexed apart
     * from its base character. Together with `charEnd`, uniquely locates the token in the baseline
     * regardless of script type.
     */
    charStart: number;

    /**
     * Exclusive end offset of this token within the owning `Segment.baselineText`, in UTF-16 code
     * units — one past the token's last code unit.
     */
    charEnd: number;
  }

  // ---------------------------------------------------------------------------
  // §2 Analysis layer — TextAnalysis, SegmentAnalysis
  // ---------------------------------------------------------------------------

  /**
   * The analysis layer for an `InterlinearProject`.
   *
   * Flat by design — it does **not** mirror the text layer's book / segment nesting. Analysis
   * payload records are linked to the text layer through the corresponding `*AnalysisLinks` arrays.
   * Consumers that need segment-local views build indexes from those links at load time.
   *
   * Keeping this layer flat avoids ceremonial container types whose only purpose is to mirror a
   * parent, and makes it trivial to add or remove analyses without touching the text hierarchy.
   *
   * Source-system mapping:
   *
   * - LCM: the set of `IWfiAnalysis` / `IWfiGloss` referenced by `ISegment.AnalysesRS` across all
   *   Scripture segments.
   * - Paratext: `LexemeCluster` / `WordAnalysis` data across the merged `InterlinearData` files (all
   *   books, all languages).
   * - BT Extension: per-token `gloss` / `lemmaText` / `senseIds` across the `Translation` side.
   */
  export interface TextAnalysis {
    /**
     * Per-segment analysis payload records. Carries only segment-level data (free / literal
     * translations); token-level data lives in `tokenAnalyses`.
     *
     * Competing analyses are permitted: a single segment may have multiple linked `SegmentAnalysis`
     * entries (e.g. an AI-drafted back translation alongside a human-edited one), distinguished by
     * `status` / `confidence` / `producer`.
     *
     * **Invariant:** for a given segment, at most one linked `SegmentAnalysisLink` should have
     * `status: 'approved'`. That linked analysis is the canonical segment-level analysis for
     * rendering; alternates are available to review workflows via the other statuses. Whatever
     * writes an approved link owns this invariant; nothing enforces it at runtime, and a breach is
     * reported at the storage boundary rather than repaired.
     */
    segmentAnalyses: SegmentAnalysis[];

    /**
     * Links each `SegmentAnalysis.id` to a single `Segment.id`, along with review metadata for that
     * assignment.
     */
    segmentAnalysisLinks: SegmentAnalysisLink[];

    /**
     * Token-level analysis payload records, flat across the whole text. The text layer keeps every
     * token (words and punctuation) but this list typically includes only tokens being analyzed —
     * punctuation is omitted rather than stored with empty analyses.
     *
     * Competing analyses are permitted: a single token may have multiple linked `TokenAnalysis`
     * entries (e.g. a parser's suggestion alongside a human's choice), distinguished by `status` /
     * `confidence` / `producer`.
     *
     * **Invariant:** for a given token, at most one linked `TokenAnalysisLink` should have `status:
     * 'approved'`. That linked analysis is the canonical analysis for rendering; alternates are
     * available to review workflows via the other statuses (`'suggested'`, `'candidate'`,
     * `'rejected'`, `'stale'`). Whatever writes an approved link owns this invariant; nothing
     * enforces it at runtime, and a breach is reported at the storage boundary rather than
     * repaired.
     */
    tokenAnalyses: TokenAnalysis[];

    /**
     * Links each `TokenAnalysis.id` to one token snapshot, along with review metadata for that
     * assignment.
     */
    tokenAnalysisLinks: TokenAnalysisLink[];

    /**
     * Multi-token phrase analyses, flat across the whole text. A phrase may group adjacent or
     * disjoint tokens and carries its own gloss. A phrase's member tokens may span multiple
     * segments.
     *
     * Competing phrases are permitted: a given token may appear in multiple linked `PhraseAnalysis`
     * records (e.g. a suggested phrase grouping plus a human-approved one) distinguished by
     * `status`.
     *
     * **Invariants:**
     *
     * - At most one linked `PhraseAnalysisLink` containing a given token should have `status:
     *   'approved'`. That phrase is canonical for rendering.
     * - A token may carry both a `TokenAnalysis` _and_ an approved `PhraseAnalysis`; the per-token
     *   parse coexists with the phrase-level gloss and is not a competing analysis.
     */
    phraseAnalyses: PhraseAnalysis[];

    /**
     * Links each `PhraseAnalysis.id` to one or more token snapshots, along with review metadata for
     * that assignment. One link per phrase occurrence; occurrences analyzed identically share one
     * payload.
     */
    phraseAnalysisLinks: PhraseAnalysisLink[];
  }

  /**
   * Shared link metadata for attaching an analysis payload record to text-layer targets.
   *
   * A link is the per-target record: one per token, segment, or phrase that carries an analysis.
   * Its timestamps therefore track the history of **this target's** annotation, as distinct from
   * the history of the analysis content itself, which lives on {@link Analysis}. The two diverge
   * whenever a payload is shared: a token that adopts a gloss another token established gets a
   * fresh link `createdAt` while the payload keeps its older one.
   */
  export interface AnalysisLink {
    /**
     * Unique within its layer of the owning `TextAnalysis` — identifies this link, which
     * `analysisId` cannot, since targets analyzed identically share one payload.
     */
    id: string;

    /** The `Analysis.id` for the linked analysis payload record. */
    analysisId: string;

    /**
     * ISO 8601 timestamp of when this text-layer target was first given an analysis. A link
     * outlives a change of payload, so this dates the target's first annotation rather than its
     * attachment to whichever payload it currently points at.
     */
    createdAt: string;

    /**
     * ISO 8601 timestamp of the most recent write to this attachment: the linked payload swapped
     * for another, the stored token snapshot refreshed, or a write reaching the payload by way of
     * this target. Purely internal re-keying — a payload converging onto a content-identical one —
     * does not count, since no write was aimed at this target.
     */
    updatedAt: string;

    /** Review status of this analysis assignment. */
    status: AssignmentStatus;

    /** How much to trust this analysis assignment. */
    confidence?: Confidence;
  }

  /** Links one `SegmentAnalysis` payload record to a single source segment. */
  export interface SegmentAnalysisLink extends AnalysisLink {
    /** Reference to the corresponding `Segment.id` in the text layer. */
    segmentId: string;
  }

  /**
   * Shared base for all analysis payload record types (`SegmentAnalysis`, `TokenAnalysis`,
   * `PhraseAnalysis`). Carries fields common to each analysis payload: stable identity, token
   * surface text, and optional provenance.
   */
  export interface Analysis {
    /** Unique within the owning `TextAnalysis` — stable reference for this record. */
    id: string;

    /**
     * ISO 8601 timestamp of when this record was created.
     *
     * Scoped to the record, not to any one token: because token analyses that mean the same thing
     * share a single payload record, this marks when that shared record was made, not when a
     * particular token adopted it. Per-token adoption times live on the corresponding
     * {@link AnalysisLink}. It is not a claim about the content, which an in-place edit rewrites
     * while leaving this untouched. Phrase payloads are shared across occurrences the same way.
     * Segment payloads stand one-to-one with their links, so for those the distinction collapses
     * and the pair agree.
     */
    createdAt: string;

    /**
     * ISO 8601 timestamp of the most recent write to this record. Tracks writes rather than a
     * content diff, so a write that resolves to the value already stored still counts. Attaching
     * the payload to a further token leaves it untouched, since that write lands on the link
     * alone.
     *
     * The exception is a payload shared by several targets: an edit aimed at one of them that
     * resolves to the value already stored leaves this untouched, stamping only that target's
     * link.
     */
    updatedAt: string;

    /** Surface form of the analyzed text span (token, phrase, or segment). */
    surfaceText: string;

    /**
     * How much to trust this analysis. Independent of who produced it — see `producer` /
     * `sourceUser`.
     */
    confidence?: Confidence;

    /**
     * Free-form tag identifying what produced this analysis — e.g. `"human"`, `"parser"`,
     * `"eflomal"`, or a specific tool name.
     */
    producer?: string;

    /**
     * User identifier for human-created or human-edited analyses. Omitted for purely
     * machine-generated entries. Both `producer` and `sourceUser` may be set simultaneously when a
     * human uses a tool-assisted workflow; `producer` names the tool and `sourceUser` identifies
     * the human reviewer.
     */
    sourceUser?: string;
  }

  /**
   * Per-segment analysis payload record. Carries data that belongs to a segment as a whole (free /
   * literal translations). Token analyses and phrases live on `TextAnalysis` directly.
   *
   * Source-system mapping:
   *
   * - LCM: one `ISegment`'s segment-level data. `freeTranslation` = `ISegment.FreeTranslation`
   *   (multi-string). `literalTranslation` = `ISegment.LiteralTranslation`.
   * - Paratext: free / literal translations are not stored in Paratext interlinear data — this record
   *   is typically absent for Paratext-origin analyses unless synthesized.
   * - BT Extension: free / literal translations are not natively stored — typically absent unless
   *   synthesized.
   */
  export interface SegmentAnalysis extends Analysis {
    /** Idiomatic translation of the segment. */
    freeTranslation?: MultiString;

    /** Word-for-word translation. May be generated from token glosses. */
    literalTranslation?: MultiString;
  }

  // ---------------------------------------------------------------------------
  // §3 TokenAnalysis — parse + 1:1 gloss
  // ---------------------------------------------------------------------------

  /** Links one `TokenAnalysis` payload record to exactly one token snapshot. */
  export interface TokenAnalysisLink extends AnalysisLink {
    /** Token that this analysis refers to. */
    token: TokenSnapshot;
  }

  /**
   * Analysis of a single token: a word-level (1:1) gloss plus optional morpheme-level parse.
   *
   * `gloss` is a free-form gloss string for the token (keyed by analysis-language tag).
   *
   * `glossSenseRef` resolves the gloss through a specific sense in a lexicon. When set, the sense's
   * gloss text can be surfaced and refreshed automatically if the lexicon is edited.
   *
   * Both may be present simultaneously. When they are, `gloss` takes precedence for rendering: the
   * local override wins over the lexicon-derived value.
   *
   * `morphemes` carries the parse information. Each morpheme links into a lexicon via `entryRef` /
   * `senseRef`.
   *
   * Source-system mapping:
   *
   * - LCM: `IWfiGloss` or `IWfiAnalysis` referenced from `ISegment.AnalysesRS`.
   *
   *   - `gloss` = `IWfiGloss.Form` (IMultiUnicode, keyed by analysis writing system)
   *   - `morphemes` populated from `IWfiAnalysis.MorphBundlesOS`
   *   - `pos` = GUID of `IWfiAnalysis.CategoryRA`
   *   - `features` derived from `MsFeaturesOA` (`IFsFeatStruc`, flattened)
   *   - `confidence` from `ICmAgentEvaluation` (reduced across agents)
   *   - `status` = `approved` when `ISegment.AnalysesRS` directly references the analysis; `suggested`
   *       for parser-generated
   *   - `producer` / `sourceUser` populated from the producing `ICmAgent` (name and, for human agents,
   *       `ICmAgent.HumanRA`)
   * - Paratext: `LexemeCluster` + `WordAnalysis`.
   *
   *   - `gloss` resolved from the selected `LexiconSense.Gloss` (per-language strings)
   *   - `morphemes` from the `Lexeme[]` within `WordAnalysis` when `LexemeCluster.Type = WordParse`
   *   - POS is stored on the lexeme, not per-analysis
   *   - `status` / `confidence` inferred from `InterlinearLexeme.IsGuess` and `.Score`
   * - BT Extension: synthesized per-token from `gloss` / `lemmaText` / `senseIds`.
   *
   *   - Gloss is stored per-token rather than as shared analysis objects, so each token gets its own
   *       `TokenAnalysis`
   *   - `status` from `Instance.termStatusNum` (BiblicalTermStatus), and `confidence` is inferred from
   *       that status
   *   - No morpheme decomposition, so `morphemes` is either empty or a single whole-word morpheme
   *   - `pos` available from Macula TSV for source-language tokens only
   */
  export interface TokenAnalysis extends Analysis {
    /**
     * Ordered morpheme breakdown. Present when the analysis reaches sub-word granularity (e.g. an
     * LCM `IWfiAnalysis` with `MorphBundlesOS`). Absent when the analysis treats the token as a
     * single whole-word unit.
     */
    morphemes?: MorphemeAnalysis[];

    /**
     * Whether `morphemes` were split from a different spelling than `surfaceText` and await the
     * reader re-splitting or confirming them. Not part of analysis identity.
     */
    morphemesStale?: boolean;

    /** Part of speech (free-form tag or lexicon POS id). */
    pos?: string;

    /**
     * Morphosyntactic features as a flat attribute-value map (e.g. `{ Case: "Nom", Number: "Sg"
     * }`).
     */
    features?: Record<string, string>;

    /**
     * Free-form gloss string keyed by BCP 47 analysis-language tag. Takes precedence over
     * `glossSenseRef` when both are present.
     */
    gloss?: MultiString;

    /**
     * Reference to the lexicon sense whose gloss text this analysis uses. May coexist with `gloss`.
     *
     * When both are present, `gloss` is the active rendering value, and `glossSenseRef` is retained
     * so the lexicon link is not lost.
     */
    glossSenseRef?: SenseRef;
  }

  /**
   * Analysis of one morpheme within a token's parse. `MorphemeAnalysis` owns the morpheme itself:
   * `form` and `writingSystem` store the structural data directly, while the optional refs link it
   * into a lexicon for lexical resolution.
   *
   * `form` is the morpheme's surface text as it appeared in this analysis context, which may differ
   * from the citation form on the referenced lexicon entry (e.g. under phonological conditioning).
   *
   * The `*Ref` fields all point into a lexicon; the mapping below gives only where their ids come
   * from. Surface / citation forms, definitions, POS, inflection class, and other lexical
   * information are read from the lexicon and not duplicated here.
   *
   * Source-system mapping:
   *
   * - LCM: `IWfiMorphBundle` (1:1).
   *
   *   - `form` = `IWfiMorphBundle.Form`
   *   - `entryRef` = GUID of the `ILexEntry` that owns `IWfiMorphBundle.MorphRA` (an `IMoForm`, via
   *       `LexemeFormOA` or `AlternateFormsOS`)
   *   - `senseRef` = GUID of `IWfiMorphBundle.SenseRA`
   *   - `allomorphRef` = GUID of `IWfiMorphBundle.MorphRA` (the specific `IMoForm`)
   *   - `grammarRef` = GUID of `IWfiMorphBundle.MsaRA` (`IMoMorphSynAnalysis`)
   * - Paratext: each `Lexeme` within a `WordAnalysis`.
   *
   *   - `form` = `Lexeme.LexicalForm`
   *   - `entryRef` = `Lexeme.Id` (LexemeKey-derived)
   *   - `senseRef` = the selected `SenseId` from `LexemeData`
   *   - `allomorphRef` / `grammarRef` are populated only when an integrated provider (e.g. FLEx via
   *       `IntegratedLexicalProvider`) is active; the built-in XML lexicon has no separate
   *       allomorph or MSA concepts
   * - BT Extension: not natively modeled as morphemes; a whole-word morpheme can be synthesized.
   *
   *   - `form` = `Token.text`
   *   - `entryRef` = `headwordId` (BT Extension's HeadWord lemma corresponds to the FieldWorks
   *       LexemeForm / elsewhere allomorph)
   *   - `senseRef` = `senseIds[0]`
   *   - `allomorphRef` / `grammarRef` are left unset; BT Extension does not carry these
   *   - Macula TSV `morph` / `stem` fields can supply the specific allomorphic form when it differs
   *       from the lemma
   */
  export interface MorphemeAnalysis {
    /**
     * Unique within the owning `TokenAnalysis.morphemes` array — used as the cross-reference key by
     * `MorphemeLink.morphemeId`.
     */
    id: string;

    /** The morpheme form as it appears in this analysis (surface text). */
    form: string;

    /** Writing system of `form`. */
    writingSystem: string;

    /**
     * Lexicon entry this morpheme resolves to. Present for most analyzed morphemes; absent when the
     * morpheme has not yet been linked to a lexicon entry (e.g. an unreviewed parser suggestion).
     */
    entryRef?: EntryRef;

    /**
     * Specific sense of the entry used here. Requires `entryRef` to be meaningful; absent when the
     * entry has not been sense-disambiguated.
     */
    senseRef?: SenseRef;

    /**
     * Specific allomorph (surface variant) within the entry, an `IMoForm` when the authority is the
     * Lexicon extension. Absent when allomorph-level detail is not available (e.g. BT Extension
     * imports).
     */
    allomorphRef?: AllomorphRef;

    /**
     * Morphosyntactic analysis (MSA): grammar / POS information tied to this (entry x sense x
     * allomorph) usage. Points at the MSA record in the lexicon (pending direct exposure; see
     * `GrammarRef`). Absent when MSA-level detail is not available.
     */
    grammarRef?: GrammarRef;

    /**
     * Free-form gloss string keyed by BCP 47 analysis-language tag. Analogous to
     * `TokenAnalysis.gloss` but scoped to a single morpheme. Takes precedence over any gloss
     * resolved through `senseRef` when both are present.
     */
    gloss?: MultiString;
  }

  // ---------------------------------------------------------------------------
  // §4 PhraseAnalysis — multi-token gloss unit
  // ---------------------------------------------------------------------------

  /** Links one `PhraseAnalysis` payload record to one or more token snapshots. */
  export interface PhraseAnalysisLink extends AnalysisLink {
    /** Ordered snapshots of tokens that compose this phrase (one or more). */
    tokens: TokenSnapshot[];
  }

  /**
   * A multi-token unit glossed or analyzed as a single phrase.
   *
   * The linked `PhraseAnalysisLink.tokens` list holds the token snapshots (in order) that belong to
   * the phrase. The tokens may be:
   *
   * - Adjacent within one segment ("en el" → "in the")
   * - Disjoint within one segment (French "ne … pas" → "not")
   * - Spanning multiple segments (rare, but permitted)
   *
   * Every token is in the same book: a run naming two is invalid, and a producer that would emit
   * one must split it into a phrase per book instead.
   *
   * Each token may still carry its own `TokenAnalysis` alongside the phrase; the phrase contributes
   * the combined-unit gloss.
   *
   * `gloss` is a free-form phrase gloss. `senseRef` points at a lexicon sense when the phrase is a
   * multi-word lexical entry — the Lexicon extension supports both kinds via `IEntry.morphType =
   * Phrase` (contiguous) or `DiscontiguousPhrase` (e.g. "ne … pas"). Both may be present
   * simultaneously; when they are, `gloss` takes precedence for rendering.
   *
   * Provenance fields (`producer`, `sourceUser`, `confidence`, `status`) let a suggestion engine
   * record proposed phrases that a user can then approve or reject, enabling automated recognition
   * of fixed expressions without manual entry.
   *
   * Source-system mapping:
   *
   * - LCM: LCM does not natively model multi-word phrases as first-class objects. Multi-word glosses,
   *   when present, must be synthesized as `PhraseAnalysis` records during import.
   * - Paratext: a `LexemeCluster` with `Type = Phrase` spans multiple words — each such cluster
   *   becomes one `PhraseAnalysis` whose linked `PhraseAnalysisLink.tokens` enumerate the covered
   *   tokens. `senseRef` is the selected `LexemeData` reference for the phrase.
   * - BT Extension: not natively tracked. Must be synthesized during migration when adjacent tokens
   *   share the same gloss / sense.
   */
  export interface PhraseAnalysis extends Analysis {
    /**
     * Free-form gloss string keyed by BCP 47 analysis-language tag. Takes precedence over
     * `senseRef` when both are present.
     */
    gloss?: MultiString;

    /**
     * Reference to the lexicon sense this phrase maps to. May coexist with `gloss`.
     *
     * When both are present, `gloss` is the active rendering value, and `senseRef` is retained so
     * the lexicon link is not lost.
     */
    senseRef?: SenseRef;
  }

  // ---------------------------------------------------------------------------
  // §5 AlignmentLink, AlignmentEndpoint
  // ---------------------------------------------------------------------------

  /**
   * A directional alignment from one or more source-side endpoints to one or more target-side
   * endpoints. Endpoints resolve to a token or to a specific morpheme within a token's parse.
   *
   * Source-system mapping:
   *
   * - LCM: no native alignment model; links are produced by external tools and attached at import
   *   time.
   * - Paratext: not stored in interlinear data; derivable from parallel interlinear selections when
   *   two projects share versification.
   * - BT Extension: `Alignment` entity. `sourceInstances` / `targetInstances` decompose into
   *   `AlignmentEndpoint`s — one per instance. `status` from `statusNum` via BT Extension's
   *   `AlignmentStatus` enum (CREATED=0, REJECTED=1, APPROVED=2, NEEDS_REVIEW=3) — lossy mapping
   *   where CREATED and NEEDS_REVIEW both become `candidate`. `origin` from `originNum`
   *   (undocumented integer with no enum; descriptive strings defined externally).
   *   Eflomal-generated alignments leave `originNum` and `statusNum` unset (default 0, CREATED).
   */
  export interface AlignmentLink {
    /** Unique within the owning `InterlinearProject` — stable reference for this link. */
    id: string;

    /** Source-side endpoints (one or more tokens / morphemes). */
    sourceEndpoints: AlignmentEndpoint[];

    /** Target-side endpoints (one or more tokens / morphemes). */
    targetEndpoints: AlignmentEndpoint[];

    /** Review status of this alignment link. */
    status: AssignmentStatus;

    /**
     * Free-form string describing how the alignment was produced — e.g. `"manual"`, `"eflomal"`,
     * `"import-bt"`. No controlled vocabulary is enforced; consumers should treat unknown values as
     * opaque. Absent when the origin was not recorded (e.g. legacy data or default-0 BT Extension
     * imports).
     */
    origin?: string;

    /**
     * Confidence in this alignment link, independent of the confidence on any token analyses at
     * either endpoint.
     */
    confidence?: Confidence;

    /** Multilingual notes keyed by BCP 47 writing-system tag (e.g. `'en'`, `'fr'`). */
    notes?: MultiString;
  }

  /**
   * One side of an alignment link.
   *
   * When `morphemeLink` is set the link connects at the morpheme level; when it is absent the link
   * connects to the whole token.
   *
   * Because a single token may have multiple competing `TokenAnalysis` entries,
   * `morphemeLink.tokenAnalysisId` is **required** alongside `morphemeLink.morphemeId` to identify
   * the specific `TokenAnalysis` that owns the referenced morpheme.
   *
   * Resolution chain (morpheme-level): AlignmentEndpoint -> Token (via `token.tokenRef`) ->
   * TokenAnalysis (via `morphemeLink.tokenAnalysisId`) -> MorphemeAnalysis (via
   * `morphemeLink.morphemeId`) -> EntryRef -> lexicon entry -> SenseRef -> lexicon sense
   *
   * Resolution chain (token-level): AlignmentEndpoint -> Token (via `token.tokenRef`) ->
   * `Token.surfaceText` (display) / `TokenAnalysis[]` (analysis, looked up by `tokenRef`)
   *
   * Source-system mapping:
   *
   * - LCM / Paratext: endpoints produced only through external tools or parallel-project inference
   *   (see {@link AlignmentLink}).
   * - BT Extension: one endpoint per `Instance` in an `Alignment`'s `sourceInstances` /
   *   `targetInstances`. `morphemeLink` is set when the token has a morpheme-level parse; otherwise
   *   the endpoint targets the whole token.
   */
  export interface AlignmentEndpoint {
    /**
     * Token targeted by this endpoint. Identifies the token via `tokenRef` and carries a surface
     * text snapshot for drift detection.
     */
    token: TokenSnapshot;

    /**
     * When set, narrows the endpoint to a specific morpheme within the token's parse. When absent,
     * the endpoint targets the whole token.
     */
    morphemeLink?: MorphemeLink;
  }

  /**
   * A snapshot of a token at the time an alignment endpoint was created. Carries the stable token
   * reference and a copy of its surface text for drift detection.
   */
  export interface TokenSnapshot {
    /** `Token.ref` of the targeted token. */
    tokenRef: string;

    /**
     * Surface text of the token at link-creation time — used for drift detection. A link whose
     * endpoint snapshot no longer matches the current `Token.surfaceText` is stale; consumers flip
     * the link's `status` to `'stale'` to prompt re-review.
     */
    surfaceText: string;

    /**
     * How many tokens of the snapshot's normalized form its verse held when the link was written,
     * or when re-anchoring last placed the link. A verse that later holds fewer tells re-anchoring
     * that the copy removed may have been this one. Absent on snapshots written without the text at
     * hand, which re-anchor as though every identical word in the verse were stored.
     */
    formCount?: number;
  }

  /**
   * Identifies a specific morpheme within a token's parse for morpheme-level alignment endpoints.
   * Both fields are required together: `tokenAnalysisId` selects the `TokenAnalysis` (since a token
   * may have multiple competing analyses) and `morphemeId` selects the morpheme within it.
   */
  export interface MorphemeLink {
    /** The `TokenAnalysis.id` that owns the referenced morpheme. */
    tokenAnalysisId: string;

    /** Specific `MorphemeAnalysis.id` within the identified `TokenAnalysis.morphemes`. */
    morphemeId: string;
  }

  // ---------------------------------------------------------------------------
  // §6 SegmentationDelta — user-defined segment boundaries
  // ---------------------------------------------------------------------------

  /**
   * A user's custom segment boundaries, stored as a delta from the default one-segment-per-verse
   * segmentation rather than as explicit segment definitions.
   *
   * A segment is a maximal contiguous run of the book's document-order token stream between "start"
   * tokens; by default the start tokens are each verse's first token. This delta records where the
   * user's boundaries differ:
   *
   * - A verse's first token in `removedVerseStarts` no longer starts a segment, so that verse is
   *   **merged** into the preceding segment.
   * - A mid-verse token in `addedStarts` starts a new segment, **splitting** its verse.
   *
   * Anchoring to token refs lets the model degrade gracefully when the baseline drifts: an anchor
   * whose token no longer exists is ignored on load, leaving other boundaries intact. Because a
   * segment is always a contiguous run between start tokens, discontiguous segments are
   * unrepresentable by construction.
   *
   * Absent (`undefined`) or the empty delta ⇒ the default verse segmentation.
   */
  export interface SegmentationDelta {
    /**
     * Refs of a verse's first token that should **not** start a segment, merging that verse into
     * the preceding segment. This is the verse's leading token of **any** type (a verse beginning
     * with punctuation contributes that punctuation ref), matching how default starts are derived.
     * A ref whose token no longer exists is ignored on load.
     */
    removedVerseStarts: string[];

    /**
     * Mid-verse word tokens that should start a new segment, splitting the verse before each
     * (leading punctuation stays with the run it follows). Each carries the surface text it was
     * split before, so an edit that shifts offsets cannot move it onto another word; a snapshot
     * whose ref no longer names a token of its surface text is ignored on load.
     */
    addedStarts: TokenSnapshot[];
  }

  // ---------------------------------------------------------------------------
  // §7 InterlinearProject — persisted project envelope
  // ---------------------------------------------------------------------------

  /**
   * The storage envelope for one interlinearizer project. Multiple projects may exist for the same
   * source project (e.g. different analysis languages, or different target alignments).
   *
   * The token hierarchy (`Book` / `Segment` / `Token`) is **not** stored here — it is rebuilt from
   * Platform.Bible's USJ on each load. Only the analysis data and alignment links are persisted.
   * Token-level drift is detected via `token.surfaceText` snapshots on `AlignmentEndpoint`
   * records.
   *
   * Projects are stored via `papi.storage` (extension-host only) under two keys:
   *
   * - `'projectSummaries'` — the summary of every project, in creation order.
   * - `'project:{id}'` — JSON-serialized `InterlinearProject` for each project.
   */
  export interface InterlinearProject {
    /** UUID v4 generated at creation time. */
    id: string;

    /**
     * Which revision of this envelope's shape the record conforms to. A version higher than the
     * reader knows was written by a newer build, whose fields this build cannot represent; storage
     * refuses such a record on read, and so leaves it on disk intact for the build that can read
     * it. Every write stamps the current revision, which is why a lower version — a record this
     * build can still read whole — must be brought up to this shape before it is written back, once
     * a second revision exists to migrate from.
     */
    modelVersion: number;

    /** ISO 8601 creation timestamp. */
    createdAt: string;

    /**
     * ISO 8601 timestamp of the most recent modification. Set to `createdAt` at creation and
     * refreshed on every metadata or analysis/segmentation write. Used to sort the project picker
     * by recency and to distinguish otherwise-identical unnamed projects.
     */
    updatedAt: string;

    /** Optional user-facing name for the project. */
    name?: string;

    /** Optional user-facing description of the project's purpose. */
    description?: string;

    /** Platform.Bible project ID for the source text (the side being analyzed). */
    sourceProjectId: string;

    /**
     * Platform.Bible project ID for the target text. Present only for bilateral alignment projects
     * (e.g. BT Extension imports) where `AlignmentLink.targetEndpoints` must resolve to tokens in a
     * second text. Omitted for analysis-only projects (LCM, PT9 single-sided glossing).
     *
     * BT Extension: corresponds to one `Translation` scoped to two sides (`Translation.sideNum`).
     * By BT convention `sideNum = 1` is the source and `sideNum = 2` is the target;
     * `sourceProjectId` maps to the side-1 project and `targetProjectId` maps to the side-2
     * project.
     */
    targetProjectId?: string;

    /**
     * BCP 47 tags for all languages used in glosses and annotations (e.g. `['en']`). Populates
     * `MultiString` keys in `TokenAnalysis`, `SegmentAnalysis`, and `PhraseAnalysis` records. The
     * first tag is the language glosses are shown and edited in.
     *
     * Source-system mapping:
     *
     * - LCM: the set of writing systems present on `IWfiGloss.Form` (one tag per analysis language in
     *   the project).
     * - Paratext: one tag per merged `GlossLanguage` file
     *   (`Interlinear_{language}/Interlinear_{language}_{book}.xml`).
     * - BT Extension: typically a single language; set from the per-token `gloss` writing system.
     */
    analysisLanguages: string[];

    /** Analysis layer. Empty at creation; populated as the user annotates tokens. */
    analysis: TextAnalysis;

    /**
     * Token- or morpheme-level alignment links. Absent (`undefined`) at creation for analysis-only
     * projects; present (possibly empty) for bilateral alignment projects. Populated as the user
     * aligns source and target tokens.
     */
    links?: AlignmentLink[];

    /**
     * User-defined segment boundaries as a delta from the default verse segmentation. Absent
     * (`undefined`) ⇒ the default one-segment-per-verse segmentation. See
     * {@link SegmentationDelta}.
     */
    segmentation?: SegmentationDelta;

    /**
     * Provenance recorded by the Paratext 9 interlinear import; absent on user-created projects.
     * While present, `updateAnalysis` and `updateProjectMetadata` reject the project and only
     * `savePt9Import` replaces its content: a repeat import for the same `sourceProjectId` writes
     * this project in place instead of creating another, so at most one project per source carries
     * this field. `deleteProject` still accepts it. `InterlinearizerLoader` renders a project
     * carrying this field read-only.
     */
    pt9Import?: {
      /**
       * SHA-256 hex of each imported source file, keyed by project-relative path, exactly as the
       * source projectInterface reported it at import time. A later import compares a fresh
       * manifest against this to decide whether the source changed since this import.
       */
      fileHashes: Record<string, string>;

      /** ISO 8601 timestamp of the import that produced the current analysis. */
      importedAt: string;
    };
  }

  /**
   * The configuration a project declares for its analysis: the languages its glosses are written
   * in, and the target text it aligns to, if any.
   */
  export type ProjectConfig = Pick<InterlinearProject, 'analysisLanguages' | 'targetProjectId'>;

  /**
   * What the surviving analysis says once a merge settles. Every field is written as given. An
   * absent field clears what the record held, because the merge decided against a value.
   */
  export interface MergedContent {
    /** Gloss in the language the merge is conducted in, blank clearing it. */
    gloss: string;
    /**
     * Analysis `gloss` was taken from, whose sense the survivor keeps resolving it through. Absent
     * when the reader typed the gloss, which leaves the survivor no sense.
     */
    glossFromAnalysisId?: string;
    morphemes: readonly MorphemeAnalysis[];
    /** Whether `morphemes` stand as split from a different spelling, awaiting the reader. */
    morphemesStale?: boolean;
    pos?: string;
    features?: Readonly<Record<string, string>>;
    confidence?: Confidence;
  }

  /**
   * Names a change to a session's analysis. A command sent again under the id of a change the
   * session has applied replies as it did then, applying nothing. A command sent with none is named
   * afresh.
   */
  export type ChangeId = string;

  /**
   * What a started-over draft starts from: a copy of the stored project `interlinearProjectId`, or
   * an empty draft with the configuration a New dialog collected.
   */
  export type DraftStart =
    | { interlinearProjectId: string }
    | {
        /** BCP 47 tags of the languages that the draft is analyzed in. */
        analysisLanguages: string[];
        /** Retained to prefill Save As; omitted when left blank. */
        suggestedDescription?: string;
      };

  /** What every session command's one argument holds beside the command's own fields. */
  export type SessionCommandArgs = {
    /** The id that `interlinearizer.openSession` replied with. */
    sessionId: string;
  };

  /** What every session edit's one argument holds beside the edit's own fields. */
  export type SessionEditArgs = SessionCommandArgs & {
    /** Names the change; absent, the session names it. */
    changeId?: ChangeId;
  };

  /**
   * A host query whose answer a change can alter beyond the books, analyses and forms that the
   * change names. A view refetches the query when a change names it.
   */
  export type AnalysisQuery =
    'getCatalogRows' | 'getConcordance' | 'getSegments' | 'getStaleSummary' | 'getTextReadStatus';

  /** Outline indexes `[start, end)` of a book's segments. */
  export type SegmentRange = { start: number; end: number };

  /** A book a change touched. */
  export type ChangedBook = {
    bookId: string;
    /**
     * The runs of its segments whose analysis the change touched, in outline order, at the indexes
     * of the outline the change leaves. Absent when the change touched the whole book: its text or
     * its boundaries, or analysis in a book the host held no outline for.
     */
    ranges?: SegmentRange[];
    /**
     * Present when the change put or removed a stale free translation in the book. Such a change
     * can move orphaned cards anywhere in the book.
     */
    staleTranslations?: true;
    /**
     * Present when the change put or removed a stale token or phrase link in the book. Such a
     * change can change the stale flags of the book's outline.
     */
    staleGlosses?: true;
  };

  /** What one change to a session's analysis touched. */
  export type AnalysisChange = {
    books: ChangedBook[];
    /** The analyses whose payload, or whose links, the change put or removed. */
    analysisIds: string[];
    /**
     * The normalized surface forms whose pool buckets, or whose approvals, the change may have
     * changed.
     */
    forms: string[];
    /** The queries whose answers the change may have changed. */
    queries: AnalysisQuery[];
  };

  /** What one change to a session's analysis touched, as the session reports it. */
  export type SessionAnalysisChange = {
    sessionId: string;
    /** The id the change was sent under, or a fresh one for a change no command made. */
    changeId: ChangeId;
    /**
     * Present when the change leaves the draft's unsaved mark as it was, as re-anchor passes and
     * the whole-text read do. Absent from the report of an edit command, an undo or a redo.
     */
    keepsUnsavedMark?: true;
  } & AnalysisChange;

  /** A command whose removals a preview reports, named by its intent, with its arguments. */
  export type RemovalPreviewRequest =
    | { intent: 'clearAnalysisGlosses'; analysisIds: string[] }
    | { intent: 'discardStaleAnalysis'; analysisId: string; tokenRef: string }
    | {
        intent: 'reapplyStaleAnalysis';
        analysisId: string;
        staleTokenRef: string;
        tokenRef: string;
        surfaceText: string;
      };

  /**
   * The always-present working buffer for a single source project, which each edit is stored to.
   * Decoupled from the user's saved {@link InterlinearProject}s: it is stored under its own
   * `draft:{sourceProjectId}` key, is never listed among the project summaries, and is never shown
   * in the project picker.
   *
   * The draft is the runtime source of truth for the analysis being edited. Every gloss / phrase
   * write is persisted here (so work is never lost), independent of the active project. The active
   * project — the **Save target** — is tracked separately in WebView state; `Save` copies the
   * draft's analysis into it, and `Save As` copies it into a new or existing project.
   *
   * As with {@link InterlinearProject}, the `Book` hierarchy is not stored — it is rebuilt from USJ
   * on load. Alignment `links` are intentionally not carried here yet (there is no link-editing
   * feature); `Save` preserves a target project's existing links via `updateAnalysis`.
   */
  export interface DraftProject {
    /** Platform.Bible source project ID this draft belongs to; equals the storage key suffix. */
    sourceProjectId: string;

    /**
     * Which revision of this envelope's shape the record conforms to, following the same rules as
     * {@link InterlinearProject.modelVersion}.
     */
    modelVersion: number;

    /**
     * BCP 47 tags for the gloss / annotation languages used while editing this draft. Seeded from
     * the platform UI language for a fresh source, or copied from a project when one is opened into
     * the draft. Used as the new project's `analysisLanguages` on Save As.
     */
    analysisLanguages: string[];

    /**
     * Platform.Bible target-text project ID, present only when the draft was opened from a
     * bilateral alignment project. Carried so Save As can recreate the bilateral binding.
     */
    targetProjectId?: string;

    /**
     * Description typed in the "New" dialog, retained to prefill the Save As dialog. The C# host
     * stores it as the interlinear project's description.
     */
    suggestedDescription?: string;

    /** The live analysis being edited. Empty for a fresh draft. */
    analysis: TextAnalysis;

    /**
     * Whether the draft has diverged from its active project (the Save target) since the last Save
     * / Save As / Open / New. Drives the discard confirmation and the tab's unsaved-changes
     * indicator. `true` after any edit; reset to `false` whenever the draft is synced to a
     * project.
     */
    dirty: boolean;

    /**
     * User-defined segment boundaries being edited, as a delta from the default verse segmentation.
     * Absent (`undefined`) ⇒ the default one-segment-per-verse segmentation. Carried to the active
     * project on Save. See {@link SegmentationDelta}.
     */
    segmentation?: SegmentationDelta;
  }

  /** A draft without its analysis or boundaries, which the view reads whole. */
  export type DraftEnvelope = Omit<DraftProject, 'analysis' | 'segmentation'>;
}
