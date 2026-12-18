# Keyboard shortcuts

Every key and modifier gesture the extension handles, as entries for core's catalog, `src/shared/data/keyboard-shortcuts.data.ts`. paratext-10-studio's paranext-core patch adds them there, because the extension is bundled into that product rather than into core.

When you add, change or remove a key handler, update the matching entry here and tell paratext-10-studio's maintainers.

Each `locations` path is relative to this repo. Core's catalog test checks that every location resolves to a file in core, so the patch must exempt these entries from that check, or point them somewhere that resolves. The `command` entries show their chord in the Interlinearizer top menu; core's test then needs an `EXPECTED_MENU_HINTS` row for each, with `menus: []`, since it scans only core's own menus.

```ts
  {
    id: 'interlinearizer-undo',
    purpose: 'Undo the latest edit to the interlinear draft',
    category: 'Editing',
    // A text field with uncommitted typing keeps the chord for its own undo. On a non-Latin
    // layout the chord takes the key in the Latin Z position.
    context: 'Interlinearizer, except in a text field with uncommitted typing',
    command: 'interlinearizer.undo',
    keys: { macOS: '⌘Z', windows: 'Ctrl+Z', linux: 'Ctrl+Z' },
    locations: ['src/hooks/useUndoRedoKeys.ts', 'src/components/InterlinearizerLoader.tsx'],
  },
  {
    id: 'interlinearizer-redo',
    purpose: 'Redo the latest undone edit to the interlinear draft',
    category: 'Editing',
    // A text field whose own undo just ran keeps redo, so its typing can be restored.
    context: 'Interlinearizer, except in a text field with uncommitted typing',
    command: 'interlinearizer.redo',
    keys: { macOS: '⇧⌘Z', windows: 'Ctrl+Y / Ctrl+Shift+Z', linux: 'Ctrl+Y / Ctrl+Shift+Z' },
    locations: ['src/hooks/useUndoRedoKeys.ts', 'src/components/InterlinearizerLoader.tsx'],
  },
  {
    id: 'interlinearizer-next-segment-to-review',
    purpose: 'Jump to the next segment to review',
    category: 'Navigation',
    // The keys Paratext 9 gives its jump to the next unfinished verse. A held key jumps once.
    // On a Mac keyboard without Page Down, the chord is fn+⌥↓.
    context: 'Interlinearizer, text fields included',
    command: 'interlinearizer.nextSegmentToReview',
    keys: { macOS: '⌥⇟', windows: 'Alt+PageDown', linux: 'Alt+PageDown' },
    locations: ['src/hooks/useReviewJumpKeys.ts', 'src/components/InterlinearizerLoader.tsx'],
  },
  {
    id: 'interlinearizer-previous-segment-to-review',
    purpose: 'Jump to the previous segment to review',
    category: 'Navigation',
    // On a Mac keyboard without Page Up, the chord is fn+⌥↑.
    context: 'Interlinearizer, text fields included',
    command: 'interlinearizer.previousSegmentToReview',
    keys: { macOS: '⌥⇞', windows: 'Alt+PageUp', linux: 'Alt+PageUp' },
    locations: ['src/hooks/useReviewJumpKeys.ts', 'src/components/InterlinearizerLoader.tsx'],
  },
  {
    id: 'interlinearizer-reveal-boundary-controls',
    purpose:
      'While held, show the controls that split and merge segments, and the tooltips that describe them',
    category: 'View',
    context: 'Interlinearizer',
    keys: { macOS: '⌥ (hold)', windows: 'Alt (hold)', linux: 'Alt (hold)' },
    locations: [
      'src/hooks/useAltHeldAttribute.ts',
      'src/components/Interlinearizer.tsx',
      'src/components/alt-key-hint.tsx',
      'src/components/AltHoverTooltip.tsx',
    ],
  },
  {
    id: 'interlinearizer-split-segment',
    purpose: 'Split the segment at the gap between two words',
    category: 'Editing',
    context: 'Interlinearizer, on a gap in a segment’s text or on a split marker in the phrase strip',
    keys: { macOS: '⌥ click', windows: 'Alt+click', linux: 'Alt+click' },
    locations: ['src/components/SegmentView.tsx', 'src/components/PhraseStripParts.tsx'],
  },
  {
    id: 'interlinearizer-side-panel-resize',
    purpose:
      'Resize the side panel a step at a time, or as far as it goes, toward the key’s direction on screen',
    category: 'View',
    // The platform handle answers these keys itself in a left-to-right interface; the extension
    // answers them in a right-to-left one, where the handle would move the wrong way.
    context: 'Interlinearizer, focus on the side panel’s resize handle',
    keys: { macOS: '← / → / ↖ / ↘', windows: '← / → / Home / End', linux: '← / → / Home / End' },
    locations: ['src/hooks/usePanelResizeKeys.ts', 'src/components/InterlinearizerLoader.tsx'],
  },
  {
    id: 'interlinearizer-gloss-commit',
    purpose: 'Commit the gloss being typed',
    category: 'Editing',
    context: 'Interlinearizer, in a word’s gloss field with its suggestion list closed',
    keys: { macOS: '⏎', windows: 'Enter', linux: 'Enter' },
    locations: ['src/components/TokenChip.tsx'],
  },
  {
    id: 'interlinearizer-gloss-suggestions-open',
    purpose: 'Open the gloss suggestion list',
    category: 'Editing',
    context: 'Interlinearizer, in a word’s gloss field that has suggestions',
    keys: { macOS: '↓', windows: '↓', linux: '↓' },
    locations: ['src/components/TokenChip.tsx'],
  },
  {
    id: 'interlinearizer-gloss-suggestions-move',
    purpose: 'Highlight the next or previous gloss suggestion',
    category: 'Navigation',
    context: 'Interlinearizer, gloss suggestion list open',
    keys: { macOS: '↓ / ↑', windows: '↓ / ↑', linux: '↓ / ↑' },
    locations: ['src/components/TokenChip.tsx'],
  },
  {
    id: 'interlinearizer-gloss-suggestions-pick',
    purpose: 'Use the highlighted gloss suggestion, or the first if none is highlighted',
    category: 'Editing',
    context: 'Interlinearizer, gloss suggestion list open',
    keys: { macOS: '⏎', windows: 'Enter', linux: 'Enter' },
    locations: ['src/components/TokenChip.tsx'],
  },
  {
    id: 'interlinearizer-gloss-suggestions-close',
    purpose: 'Close the gloss suggestion list',
    category: 'Navigation',
    context: 'Interlinearizer, gloss suggestion list open',
    keys: { macOS: '⎋', windows: 'Esc', linux: 'Esc' },
    locations: ['src/components/TokenChip.tsx'],
  },
  {
    id: 'interlinearizer-free-translation-next',
    purpose: 'Commit the free translation and move to the next segment’s',
    category: 'Editing',
    // Ignored while an input method is composing, so Enter can confirm the composition.
    context: 'Interlinearizer, in a segment’s free translation field',
    keys: { macOS: '⏎', windows: 'Enter', linux: 'Enter' },
    locations: ['src/components/SegmentFreeTranslationInput.tsx'],
  },
  {
    id: 'interlinearizer-phrase-focus-gloss',
    purpose: 'Put the caret in the phrase’s gloss field',
    category: 'Navigation',
    context: 'Interlinearizer, focus on a phrase box',
    keys: { macOS: '⏎ / ␣', windows: 'Enter / Space', linux: 'Enter / Space' },
    locations: ['src/components/PhraseBox.tsx'],
  },
  {
    id: 'interlinearizer-phrase-edit-add-word',
    purpose: 'Add the word to the phrase being edited',
    category: 'Editing',
    context: 'Interlinearizer, editing a phrase, focus on a word outside any phrase',
    keys: { macOS: '⏎ / ␣', windows: 'Enter / Space', linux: 'Enter / Space' },
    locations: ['src/components/PhraseBox.tsx'],
  },
  {
    id: 'interlinearizer-phrase-edit-remove-word',
    purpose: 'Remove the word from the phrase being edited',
    category: 'Editing',
    context: 'Interlinearizer, editing a phrase, focus on one of its words',
    keys: { macOS: '⏎ / ␣', windows: 'Enter / Space', linux: 'Enter / Space' },
    locations: ['src/components/PhraseBox.tsx'],
  },
  {
    id: 'interlinearizer-morpheme-editor-save',
    purpose: 'Save the word’s morpheme breakdown and close the editor',
    category: 'Editing',
    // Esc closes the editor through the platform Popover.
    context: 'Interlinearizer, morpheme breakdown editor',
    keys: { macOS: '⏎', windows: 'Enter', linux: 'Enter' },
    locations: ['src/components/MorphemeEditor.tsx'],
  },
  {
    id: 'interlinearizer-catalog-field-commit',
    purpose: 'Commit the field’s edit',
    category: 'Editing',
    context: 'Analysis catalog, in a row’s gloss field or a morpheme’s',
    keys: { macOS: '⏎', windows: 'Enter', linux: 'Enter' },
    locations: ['src/components/CatalogRowEditor.tsx'],
  },
  {
    id: 'interlinearizer-catalog-field-revert',
    purpose: 'Put back the field’s committed text',
    category: 'Editing',
    context: 'Analysis catalog, in a row’s gloss field or a morpheme’s',
    keys: { macOS: '⎋', windows: 'Esc', linux: 'Esc' },
    locations: ['src/components/CatalogRowEditor.tsx'],
  },
  {
    id: 'interlinearizer-catalog-sense-search',
    purpose: 'Search the lexicon for the text',
    category: 'Editing',
    // Ignored while an input method is composing, so Enter can confirm the composition.
    context: 'Analysis catalog, in the Search the lexicon dialog’s text field',
    keys: { macOS: '⏎', windows: 'Enter', linux: 'Enter' },
    locations: ['src/components/CatalogSenseControl.tsx'],
  },
  {
    id: 'interlinearizer-language-code-submit',
    purpose: 'Add the analysis language with the code typed, or change one to it',
    category: 'Editing',
    context: 'Interlinearizer, in the language code dialog’s text field',
    keys: { macOS: '⏎', windows: 'Enter', linux: 'Enter' },
    locations: ['src/components/modals/LanguageCodePicker.tsx'],
  },
```
