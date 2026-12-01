import { useProjectSetting } from '@papi/frontend/react';
import type { TextDirection } from '../components/TextDirectionContext';

/**
 * The direction the project's text flows in, from its `platform.textDirection` setting. Any value
 * but `'rtl'`, an unreadable setting included, reads as `'ltr'`.
 */
export default function useProjectTextDirection(projectId: string): TextDirection {
  const [textDirection] = useProjectSetting(projectId, 'platform.textDirection', '');
  return textDirection === 'rtl' ? 'rtl' : 'ltr';
}
