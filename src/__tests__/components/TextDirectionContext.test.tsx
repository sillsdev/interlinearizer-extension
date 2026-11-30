/// <reference types="jest" />

import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { TextDirectionProvider, useTextDirection } from '../../components/TextDirectionContext';

describe('useTextDirection', () => {
  it('reads LTR outside a provider', () => {
    const { result } = renderHook(() => useTextDirection());

    expect(result.current).toBe('ltr');
  });

  it("reads the provider's direction", () => {
    const { result } = renderHook(() => useTextDirection(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <TextDirectionProvider value="rtl">{children}</TextDirectionProvider>
      ),
    });

    expect(result.current).toBe('rtl');
  });
});
