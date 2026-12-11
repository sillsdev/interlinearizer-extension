import papi, { logger } from '@papi/frontend';
import { useCallback, useEffect, useState } from 'react';
import type { InterlinearProjectSummary } from '../types/interlinear-project-summary';
import { isInterlinearProjectSummary } from '../types/type-guards';
import { perfTrack } from '../utils/perf-marks';
import { compareUpdatedAtDescending } from '../utils/project-summary-format';
import { failureNotice } from '../types/model-version';

/** Return value of {@link useProjectsForSource}. */
export type UseProjectsForSourceResult = {
  /** The source's interlinear projects; empty while loading. */
  projects: InterlinearProjectSummary[];
  /** True from the moment a load starts until its response settles. */
  isLoading: boolean;
  /** Whether the last load failed outright, leaving {@link projects} empty. */
  loadFailed: boolean;
  /** Drops a project deleted since the load from {@link projects}. */
  removeProject: (projectId: string) => void;
};

/**
 * Loads the interlinear projects belonging to `sourceProjectId`, most-recently-modified first so
 * the one the user is likeliest to want sits at the top and the modified date tells otherwise
 * identical unnamed projects apart.
 *
 * A reply that is not an array reads as an empty list. Malformed entries are skipped. Both are
 * logged only, because the list is a convenience the user can work without. A load that fails
 * outright, unparsable JSON included, sets {@link UseProjectsForSourceResult.loadFailed} and raises
 * an error notification.
 *
 * A source change or unmount abandons an in-flight load, so neither its list nor its failure can
 * land on a modal that has moved on.
 */
export default function useProjectsForSource(sourceProjectId: string): UseProjectsForSourceResult {
  const [projects, setProjects] = useState<InterlinearProjectSummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    let ignore = false;
    setIsLoading(true);
    setLoadFailed(false);
    setProjects([]);

    const load = async () => {
      try {
        const json = await perfTrack(
          'projects-fetch',
          papi.commands.sendCommand('interlinearizer.getProjectsForSource', sourceProjectId),
        );
        if (ignore) return;
        const parsed: unknown = JSON.parse(json);
        if (!Array.isArray(parsed)) {
          logger.warn('Interlinearizer: getProjectsForSource returned non-array', parsed);
          return;
        }
        const valid = parsed.filter(isInterlinearProjectSummary);
        if (valid.length !== parsed.length)
          logger.warn(
            'Interlinearizer: skipped malformed project entries',
            parsed.length - valid.length,
          );
        valid.sort((a, b) => compareUpdatedAtDescending(a.updatedAt, b.updatedAt));
        setProjects(valid);
      } catch (e) {
        if (ignore) return;
        setLoadFailed(true);
        logger.error('Interlinearizer: failed to load projects for source', e);
        await papi.notifications
          .send({
            message: failureNotice(e, '%interlinearizer_error_load_projects_failed%'),
            severity: 'error',
          })
          .catch(() => {});
      } finally {
        if (!ignore) setIsLoading(false);
      }
    };

    load();
    return () => {
      ignore = true;
    };
  }, [sourceProjectId]);

  const removeProject = useCallback(
    (projectId: string) => setProjects((current) => current.filter(({ id }) => id !== projectId)),
    [],
  );

  return { projects, isLoading, loadFailed, removeProject };
}
