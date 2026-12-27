import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DatabaseSync } from 'node:sqlite';
import {
  getGenerationById,
  initDatabase,
  insertGeneration,
  listFavoriteGenerations,
  migrateSavedPrompts,
  setGenerationFavorite,
} from './db';
import { createWorkspace } from './workspaces';

const params = (prompt: string, seed = 1) => ({ prompt, width: 64, height: 64, seed, steps: 4, cfg: 1 });

function legacyTable(db: DatabaseSync, rows: { name: string | null; prompt: string; tags?: string; at: string }[]): void {
  db.exec(`CREATE TABLE saved_prompts (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, prompt TEXT NOT NULL, negative_prompt TEXT,
    tags TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL
  )`);
  const insert = db.prepare('INSERT INTO saved_prompts (name, prompt, tags, created_at) VALUES (?, ?, ?, ?)');
  for (const r of rows) insert.run(r.name, r.prompt, r.tags ?? '[]', r.at);
}

const pinDate = (db: DatabaseSync, id: number) =>
  (db.prepare('SELECT pinned_at FROM generations WHERE id = ?').get(id) as { pinned_at: string | null }).pinned_at;

const hasLegacyTable = (db: DatabaseSync) =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'saved_prompts'").get() !== undefined;

test('favoriting puts a generation under Prompts, and un-favoriting removes it', () => {
  const db = initDatabase(':memory:');
  const a = insertGeneration(db, params('a'), 'z-image', '/out/a.png');
  insertGeneration(db, params('b'), 'z-image', '/out/b.png');
  setGenerationFavorite(db, a.id, true);
  assert.deepEqual(listFavoriteGenerations(db, 1).map((r) => r.id), [a.id]);
  setGenerationFavorite(db, a.id, false);
  assert.deepEqual(listFavoriteGenerations(db, 1), []);
});

test('pinned and Best items become favorites when the database opens, after a copy of it is made', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kvg-fav-')), 'old.db');
  const first = initDatabase(file);
  const pinned = insertGeneration(first, params('pinned'), 'z-image', '/out/p.png');
  const best = insertGeneration(first, params('best', 2), 'z-image', '/out/b.png');
  const plain = insertGeneration(first, params('plain', 3), 'z-image', '/out/n.png');
  first.exec('ALTER TABLE generations ADD COLUMN best INTEGER NOT NULL DEFAULT 0');
  first.prepare("UPDATE generations SET pinned_at = '2026-01-02' WHERE id = ?").run(pinned.id);
  first.prepare('UPDATE generations SET best = 1 WHERE id = ?').run(best.id);
  first.close();

  const db = initDatabase(file);
  assert.deepEqual([pinned, best, plain].map((r) => getGenerationById(db, r.id)?.favorite), [true, true, false]);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM generations WHERE best != 0').get() as { n: number }).n, 0);
  assert.ok(fs.existsSync(`${file}.pre-favorites-only`));
  setGenerationFavorite(db, pinned.id, false);
  db.close();

  // Nothing left to convert: an un-favorited item stays that way and no second copy is made.
  const again = initDatabase(file);
  assert.equal(getGenerationById(again, pinned.id)?.favorite, false);
  assert.ok(!fs.existsSync(`${file}.pre-favorites-only-2`));
  again.close();
});

test('the most recently favorited item comes first, and favoriting again keeps its place', async () => {
  const db = initDatabase(':memory:');
  const a = insertGeneration(db, params('a'), 'z-image', '/out/a.png');
  const b = insertGeneration(db, params('b'), 'z-image', '/out/b.png');
  setGenerationFavorite(db, a.id, true);
  await new Promise((resolve) => setTimeout(resolve, 5));
  setGenerationFavorite(db, b.id, true);
  await new Promise((resolve) => setTimeout(resolve, 5));
  setGenerationFavorite(db, a.id, true);
  assert.deepEqual(listFavoriteGenerations(db, 1).map((r) => r.id), [b.id, a.id]);
});

test('each workspace lists only its own favorites', () => {
  const db = initDatabase(':memory:');
  const other = createWorkspace(db, 'Other').id;
  const a = insertGeneration(db, params('same'), 'z-image', '/out/a.png');
  const b = insertGeneration(db, params('same', 2), 'z-image', '/out/b.png', null, other);
  setGenerationFavorite(db, a.id, true);
  setGenerationFavorite(db, b.id, true);
  assert.deepEqual(listFavoriteGenerations(db, 1).map((r) => r.id), [a.id]);
  assert.deepEqual(listFavoriteGenerations(db, other).map((r) => r.id), [b.id]);
});

test('a database from before pinning gets the column added and keeps its rows', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kvg-pin-')), 'old.db');
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE generations (
    id INTEGER PRIMARY KEY AUTOINCREMENT, prompt TEXT NOT NULL, negative_prompt TEXT, width INTEGER NOT NULL,
    height INTEGER NOT NULL, seed INTEGER NOT NULL, steps INTEGER NOT NULL, cfg REAL NOT NULL, length INTEGER,
    model_family TEXT NOT NULL, image_path TEXT NOT NULL, favorite INTEGER NOT NULL DEFAULT 0,
    hidden INTEGER NOT NULL DEFAULT 0, timing_id INTEGER, created_at TEXT NOT NULL)`);
  old.prepare(
    "INSERT INTO generations (prompt, width, height, seed, steps, cfg, model_family, image_path, created_at) VALUES ('kept', 64, 64, 1, 4, 1, 'z-image', '/out/k.png', 'x')"
  ).run();
  old.close();

  const db = initDatabase(file);
  const record = getGenerationById(db, 1);
  assert.equal(record?.prompt, 'kept');
  assert.equal(record?.favorite, false);
  assert.equal(record?.sourceImagePath, null);
  db.close();
});

test('saved prompts pin the newest matching generation and the old table is dropped', () => {
  const db = initDatabase(':memory:');
  const old = insertGeneration(db, params('castle at dusk', 1), 'z-image', '/out/old.png');
  const newest = insertGeneration(db, params('castle at dusk', 2), 'z-image', '/out/new.png');
  const other = insertGeneration(db, params('a fox', 3), 'z-image', '/out/fox.png');
  legacyTable(db, [
    { name: 'Castle', prompt: 'castle at dusk', at: '2026-01-01T00:00:00.000Z' },
    { name: null, prompt: 'a fox', at: '2026-02-01T00:00:00.000Z' },
  ]);

  assert.deepEqual(migrateSavedPrompts(db, null), { pinned: 2, exported: 0 });
  assert.equal(hasLegacyTable(db), false);
  assert.equal(pinDate(db, old.id) !== null, false);
  assert.equal(pinDate(db, newest.id) !== null, true);
  db.exec('UPDATE generations SET favorite = 1 WHERE pinned_at IS NOT NULL');
  // Newest saved prompt first, as the saved prompts were listed.
  assert.deepEqual(listFavoriteGenerations(db, 1).map((r) => r.id), [other.id, newest.id]);
});

test('when several generations match a saved prompt, the newest one is pinned', () => {
  const db = initDatabase(':memory:');
  const older = insertGeneration(db, params('same', 1), 'z-image', '/out/older.png');
  const newer = insertGeneration(db, params('same', 2), 'z-image', '/out/newer.png');
  legacyTable(db, [{ name: 'x', prompt: 'same', at: '2026-01-01T00:00:00.000Z' }]);
  migrateSavedPrompts(db, null);
  assert.equal(pinDate(db, newer.id) !== null, true);
  assert.equal(pinDate(db, older.id) !== null, false);
});

test('saved prompts without a picture are exported before the table is dropped', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kvg-pin-'));
  const exportPath = path.join(dir, 'unpinned.txt');
  const db = initDatabase(':memory:');
  insertGeneration(db, params('has a picture'), 'z-image', '/out/a.png');
  legacyTable(db, [
    { name: 'With picture', prompt: 'has a picture', at: '2026-01-01T00:00:00.000Z' },
    { name: 'Lonely', prompt: 'never generated', tags: '["moody","rain"]', at: '2026-01-02T00:00:00.000Z' },
    { name: null, prompt: 'also never generated', at: '2026-01-03T00:00:00.000Z' },
  ]);

  assert.deepEqual(migrateSavedPrompts(db, exportPath), { pinned: 1, exported: 2 });
  assert.equal(hasLegacyTable(db), false);
  const text = fs.readFileSync(exportPath, 'utf8');
  assert.match(text, /# Lonely {2}\[moody, rain\]\nnever generated/);
  assert.match(text, /# \(untitled\)\nalso never generated/);
  assert.doesNotMatch(text, /has a picture/);
});

test('nothing is dropped when unmatched prompts cannot be exported', () => {
  const db = initDatabase(':memory:');
  legacyTable(db, [{ name: 'Lonely', prompt: 'never generated', at: '2026-01-01T00:00:00.000Z' }]);

  // No export location at all.
  assert.equal(migrateSavedPrompts(db, null), null);
  assert.equal(hasLegacyTable(db), true);

  // A location that cannot be written (its folder does not exist).
  const missing = path.join(os.tmpdir(), 'kvg-no-such-dir', 'x', 'unpinned.txt');
  assert.equal(migrateSavedPrompts(db, missing), null);
  assert.equal(hasLegacyTable(db), true);

  // Once it can be written, it goes through.
  const ok = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kvg-pin-')), 'unpinned.txt');
  assert.deepEqual(migrateSavedPrompts(db, ok), { pinned: 0, exported: 1 });
  assert.equal(hasLegacyTable(db), false);
});

test('with no old table the migration does nothing', () => {
  const db = initDatabase(':memory:');
  assert.equal(migrateSavedPrompts(db, null), null);
});
