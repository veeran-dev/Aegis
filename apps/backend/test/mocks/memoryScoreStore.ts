import type { ScoreStore, StoredNews } from '../../src/news/ports';
import type { NewsScore } from '../../src/types/news';

export class MemoryScoreStore implements ScoreStore {
  readonly saved: StoredNews[] = [];
  failSave = false;

  async knownIds(): Promise<Set<string>> {
    return new Set(this.saved.map((item) => item.announcement.id));
  }
  async scoresSince(): Promise<NewsScore[]> {
    return this.saved.map((item) => item.score);
  }
  async save(item: StoredNews): Promise<void> {
    if (this.failSave) throw new Error('db down');
    this.saved.push(item);
  }
}
