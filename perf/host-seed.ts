import type { DraftProject } from 'interlinearizer';
import type { AnalysisRepository, ChangeSet } from '../src/types/analysis-repository';

/** Records per seeding apply, so no one message or commit holds a whole tier. */
const SEED_CHUNK = 5000;

function chunks<T>(records: T[]): T[][] {
  const result: T[][] = [];
  for (let i = 0; i < records.length; i += SEED_CHUNK)
    result.push(records.slice(i, i + SEED_CHUNK));
  return result;
}

/** Stores the draft's analysis, creating analyses before the links that name them. */
export async function seed(repository: AnalysisRepository, draft: DraftProject): Promise<void> {
  const { analysis } = draft;
  const creating = <T>(records: T[]) => ({ creates: records, updates: [], deletes: [] });
  const sets: ChangeSet[] = [
    ...chunks(analysis.segmentAnalyses).map((r) => ({
      intent: 'seed',
      segmentAnalyses: creating(r),
    })),
    ...chunks(analysis.tokenAnalyses).map((r) => ({ intent: 'seed', tokenAnalyses: creating(r) })),
    ...chunks(analysis.phraseAnalyses).map((r) => ({
      intent: 'seed',
      phraseAnalyses: creating(r),
    })),
    ...chunks(analysis.segmentAnalysisLinks).map((r) => ({
      intent: 'seed',
      segmentAnalysisLinks: creating(r),
    })),
    ...chunks(analysis.tokenAnalysisLinks).map((r) => ({
      intent: 'seed',
      tokenAnalysisLinks: creating(r),
    })),
    ...chunks(analysis.phraseAnalysisLinks).map((r) => ({
      intent: 'seed',
      phraseAnalysisLinks: creating(r),
    })),
  ];
  // eslint-disable-next-line no-restricted-syntax -- links must follow the analyses they name
  for (const changes of sets) {
    // eslint-disable-next-line no-await-in-loop -- links must follow the analyses they name
    await repository.apply(changes);
  }
}
