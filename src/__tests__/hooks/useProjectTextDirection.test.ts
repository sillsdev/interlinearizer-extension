/// <reference types="jest" />

import { useProjectSetting } from '@papi/frontend/react';
import { renderHook } from '@testing-library/react';
import useProjectTextDirection from '../../hooks/useProjectTextDirection';

/** Mock PlatformError shape */
type PlatformError = { message: string; platformErrorVersion: number };

function mockTextDirection(direction: string | undefined | PlatformError) {
  jest
    .mocked(useProjectSetting)
    .mockImplementation((_projectId, key, defaultState) => [
      key === 'platform.textDirection' ? direction : defaultState,
      jest.fn(),
      jest.fn(),
      false,
    ]);
}

describe('useProjectTextDirection', () => {
  it('reports RTL for a project whose text flows right to left', () => {
    mockTextDirection('rtl');

    const { result } = renderHook(() => useProjectTextDirection('test-project'));

    expect(result.current).toBe('rtl');
  });

  it.each<[string, string | undefined | PlatformError]>([
    ['a project whose text flows left to right', 'ltr'],
    ['a project that sets no direction', ''],
    ['a direction this build does not know', 'ttb'],
    [
      'a direction that cannot be read',
      { message: 'Setting unavailable', platformErrorVersion: 1 },
    ],
  ])('reports LTR for %s', (_case, direction) => {
    mockTextDirection(direction);

    const { result } = renderHook(() => useProjectTextDirection('test-project'));

    expect(result.current).toBe('ltr');
  });
});
