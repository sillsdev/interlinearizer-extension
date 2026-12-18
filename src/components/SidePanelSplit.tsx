import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from 'platform-bible-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ComponentProps, ReactNode, RefObject } from 'react';
import useLatestRef from '../hooks/useLatestRef';

/**
 * A resizable group's layout: the percentage of the group each of its panels holds, by panel id.
 * Percentages, because a group rescales any layout it is handed to sum to 100 and reports layouts
 * in that unit.
 */
export type PanelLayout = Readonly<Record<string, number>>;

/** Holds the handle that a resizable group exposes for moving its panels once the group has mounted. */
export type GroupHandleRef = Extract<
  ComponentProps<typeof ResizablePanelGroup>['groupRef'],
  RefObject<unknown>
>;

/** The percentage of a split that its list holds before the reader has ever resized it. */
export const DEFAULT_LIST_SHARE = 42;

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
  /** The percentage of the split that the list takes whenever a detail appears below it. */
  listShare: number;
  /** Receives the list's percentage of the split whenever the split changes while a detail shows. */
  onListShareChange: (listShare: number) => void;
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
 *
 * The split's size is held by the caller rather than here, so that it outlasts this component. Each
 * pane also takes its share as its default size, because a group that mounts with no height, as in
 * a hidden tab, lays itself out from those once it gains one.
 */
export default function SidePanelSplit({
  idPrefix,
  list,
  detail,
  resizeLabel,
  listShare,
  onListShareChange,
}: SidePanelSplitProps) {
  const listId = `${idPrefix}-list`;
  const detailId = sidePanelDetailId(idPrefix);

  // eslint-disable-next-line no-null/no-null
  const groupRef: GroupHandleRef = useRef(null);

  /** Whether the group knows of the detail pane, and so will accept a layout naming it. */
  const [detailRegistered, setDetailRegistered] = useState(false);
  const handleDetailRef = useCallback((handle: unknown) => {
    setDetailRegistered(!!handle);
  }, []);

  /**
   * Restores the split as the detail arrives. The group applies `defaultLayout` only when it mounts
   * with every panel that the layout names, so a detail that arrives later needs the split set
   * again. Waits on the detail having registered, because the group throws on a layout naming a
   * panel it does not yet know of.
   */
  const listShareRef = useLatestRef(listShare);
  useEffect(() => {
    if (detailRegistered)
      groupRef.current?.setLayout({
        [listId]: listShareRef.current,
        [detailId]: 100 - listShareRef.current,
      });
  }, [detailRegistered, listId, detailId, listShareRef]);

  /**
   * Records the split that the group reports, but only one that names the detail: a layout reported
   * while the detail is absent gives the list the whole group, which is not the split to restore.
   */
  const handleLayoutChanged = useCallback(
    (layout: PanelLayout) => {
      const share = layout[listId];
      if (share !== undefined && detailId in layout) onListShareChange(share);
    },
    [listId, detailId, onListShareChange],
  );

  return (
    <ResizablePanelGroup
      className="tw:flex tw:flex-1 tw:min-h-0"
      defaultLayout={{ [listId]: listShare, [detailId]: 100 - listShare }}
      groupRef={groupRef}
      onLayoutChanged={handleLayoutChanged}
      orientation="vertical"
    >
      {/* The panel renders a block box, so it is made a flex column here to pass its height down to
          the list's scroll container. */}
      <ResizablePanel
        className="tw:flex tw:min-h-0 tw:flex-col"
        defaultSize={`${listShare}%`}
        id={listId}
        minSize="6rem"
      >
        {list}
      </ResizablePanel>
      {detail !== undefined && (
        <>
          {/* Thicker than the platform's hairline, so the split reads as a boundary between panes. */}
          <ResizableHandle
            aria-label={resizeLabel}
            className="tw:aria-[orientation=horizontal]:h-2"
            data-testid={`${idPrefix}-detail-resize`}
            withHandle
          />
          <ResizablePanel
            className="tw:flex tw:min-h-0 tw:flex-col"
            defaultSize={`${100 - listShare}%`}
            id={detailId}
            minSize="8rem"
            panelRef={handleDetailRef}
          >
            {detail}
          </ResizablePanel>
        </>
      )}
    </ResizablePanelGroup>
  );
}
