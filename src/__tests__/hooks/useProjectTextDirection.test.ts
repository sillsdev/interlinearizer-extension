/// <reference types="jest" />

import { useProjectSetting } from '@papi/frontend/react';
import { renderHook } from '@testing-library/react';
import type { PlatformError } from 'platform-bible-utils';
import useProjectTextDirection from '../../hooks/useProjectTextDirection';

function mockTextDirection(direction: string | PlatformError) {
  jest
    .mocked(useProjectSetting)
    .mockImplementation((projectId, key, defaultState) => [
      key === 'platform.textDirection' && projectId === 'test-project' ? direction : defaultState,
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

  it.each<[string, string | PlatformError]>([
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
