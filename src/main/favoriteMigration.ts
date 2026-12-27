import * as fs from 'fs';
import { DatabaseSync } from 'node:sqlite';

/**
 * There used to be three tiers: pinned, favorite and Best. Favorite is now the only one, so anything pinned or
 * marked Best becomes a favorite. Only the flags change here; `syncFavoriteFiles` moves the files into the
 * favorites folder later in the same startup. A no-op once nothing is left to convert. Before the first real
 * change the database is copied next to itself (the app never deletes that copy).
 *
 * `pinned_at` lives on as the date an item was favorited (Library > Prompts is ordered by it). The `best`
 * column only exists in databases that had Best, and is cleared.
 */
export function migrateToFavoritesOnly(db: DatabaseSync, dbPath: string): { converted: number; backup: string | null } {
  const columns = db.prepare('PRAGMA table_info(generations)').all() as unknown as { name: string }[];
  const hasBest = columns.some((c) => c.name === 'best');
  const old = `favorite = 0 AND (pinned_at IS NOT NULL${hasBest ? ' OR best = 1' : ''})`;
  const count = (db.prepare(`SELECT COUNT(*) AS n FROM generations WHERE ${old}`).get() as unknown as { n: number }).n;

  let backup: string | null = null;
  if (count > 0 && dbPath !== ':memory:') {
    const base = `${dbPath}.pre-favorites-only`;
    let candidate = base;
    for (let n = 2; fs.existsSync(candidate); n++) candidate = `${base}-${n}`;
    try {
      db.exec(`VACUUM INTO '${candidate.replace(/'/g, "''")}'`);
      backup = candidate;
    } catch (err) {
      // The conversion goes ahead: without it, pinned items would lose their protection from the automatic cleanup.
      console.error('Could not copy the database before converting pins to favorites', err);
    }
  }

  db.exec(`UPDATE generations SET favorite = 1 WHERE ${old}`);
  if (hasBest) db.exec('UPDATE generations SET best = 0 WHERE best != 0');
  db.exec('UPDATE generations SET pinned_at = created_at WHERE favorite = 1 AND pinned_at IS NULL');
  return { converted: count, backup };
}
