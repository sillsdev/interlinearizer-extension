import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from 'platform-bible-react';
import type { ReactNode } from 'react';

/** Props for {@link SidePanelSplit}. */
type SidePanelSplitProps = Readonly<{
  /** Prefixes the panels' ids and the handle's test id, so two splits never share either. */
  idPrefix: string;
  /** The list the reader picks a row from. */
  list: ReactNode;
  /** The picked row's detail, or `undefined` while the list holds no row to pick. */
  detail: ReactNode;
  /** Accessible name of the handle that resizes the two panes. */
  resizeLabel: string;
}>;

/** The DOM id of the detail pane of the split that `idPrefix` names, which its rows control. */
export function sidePanelDetailId(idPrefix: string): string {
  return `${idPrefix}-detail`;
}

/**
 * A side panel's list above the detail of the row picked from it, with a handle between them that
 * resizes the two. The list fills the panel while it has no detail to show.
 *
 * Each pane keeps a fixed minimum height, so that a short window still leaves both usable.
 *
 * The group is rendered whether or not there is a detail, so that one arriving leaves the list in
 * the same place in the tree. A list that moved would remount and lose where it was scrolled to.
 */
export default function SidePanelSplit({
  idPrefix,
  list,
  detail,
  resizeLabel,
}: SidePanelSplitProps) {
  return (
    <ResizablePanelGroup className="tw:flex tw:flex-1 tw:min-h-0" orientation="vertical">
      {/* The panel renders a block box, so it is made a flex column here to pass its height down to
          the list's scroll container. */}
      <ResizablePanel
        className="tw:flex tw:min-h-0 tw:flex-col"
        defaultSize="42%"
        id={`${idPrefix}-list`}
        minSize="6rem"
      >
        {list}
      </ResizablePanel>
      {detail !== undefined && (
        <>
          {/* Thicker than the platform's hairline, so the split reads as a boundary between panes. */}
          <ResizableHandle
            aria-label={resizeLabel}
            className="tw:relative tw:z-10 tw:shadow-sm tw:aria-[orientation=horizontal]:h-2"
            data-testid={`${idPrefix}-detail-resize`}
            withHandle
          />
          <ResizablePanel
            className="tw:flex tw:min-h-0 tw:flex-col"
            defaultSize="58%"
            id={sidePanelDetailId(idPrefix)}
            minSize="8rem"
          >
            {detail}
          </ResizablePanel>
        </>
      )}
    </ResizablePanelGroup>
  );
}
