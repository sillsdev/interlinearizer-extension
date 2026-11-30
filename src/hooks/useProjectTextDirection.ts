import { useProjectSetting } from '@papi/frontend/react';
import type { TextDirection } from '../components/TextDirectionContext';

/**
 * The direction the project's text flows in, from its `platform.textDirection` setting. Anything
 * but `'rtl'` reads as `'ltr'`, a setting that cannot be read included.
 */
export default function useProjectTextDirection(projectId: string): TextDirection {
  const [textDirection] = useProjectSetting(projectId, 'platform.textDirection', '');
  return textDirection === 'rtl' ? 'rtl' : 'ltr';
}
