/// <reference types="jest" />

import { renderHook } from '@testing-library/react';
import useStoreMoveProgress from '../../hooks/useStoreMoveProgress';
import { relayMoveProgress, serveNetworkEvents } from '../cache/fake-host';

/** Progress of moving `interlinearProjectId` over `sourceProjectId`, halfway through. */
function progressOf(interlinearProjectId: string, sourceProjectId = 'src') {
  return { sourceProjectId, interlinearProjectId, moved: 5, total: 10 };
}

beforeEach(serveNetworkEvents);

describe('useStoreMoveProgress', () => {
  it('answers undefined until the host reports a move of the project', () => {
    const { result } = renderHook(() => useStoreMoveProgress('src', 'proj-1'));

    expect(result.current).toBeUndefined();
  });

  it("answers the latest progress of the project's move", () => {
    const { result } = renderHook(() => useStoreMoveProgress('src', 'proj-1'));

    relayMoveProgress(progressOf('proj-1'));

    expect(result.current).toStrictEqual({ moved: 5, total: 10 });
  });

  it.each([
    ['another project over the source', progressOf('proj-2')],
    ['the same project id over another source', progressOf('proj-1', 'other-src')],
  ])('ignores progress of %s', (_case, progress) => {
    const { result } = renderHook(() => useStoreMoveProgress('src', 'proj-1'));

    relayMoveProgress(progress);

    expect(result.current).toBeUndefined();
  });

  it('ignores every move while no project is named', () => {
    const { result } = renderHook(() => useStoreMoveProgress('src', undefined));

    relayMoveProgress(progressOf('proj-1'));

    expect(result.current).toBeUndefined();
  });

  it('forgets the progress it heard once given another project', () => {
    const { result, rerender } = renderHook(
      ({ project }: { project: string }) => useStoreMoveProgress('src', project),
      { initialProps: { project: 'proj-1' } },
    );
    relayMoveProgress(progressOf('proj-1'));

    rerender({ project: 'proj-2' });

    expect(result.current).toBeUndefined();
  });
});
