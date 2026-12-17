import type { LevelsStore } from '../../src/levels/levelsStore';
import type { LevelsSnapshot } from '../../src/types/levels';

export class MemoryLevelsStore implements LevelsStore {
  readonly saved: LevelsSnapshot[] = [];

  async save(snapshot: LevelsSnapshot): Promise<void> {
    this.saved.push(snapshot);
  }
}
