import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DatabaseSync } from 'node:sqlite';
import {
  countGenerations,
  countPinnedWithPrompt,
  getGenerationById,
  initDatabase,
  insertGeneration,
  listGenerationRefs,
  listGenerations,
  listPinnedGenerations,
  migrateSavedPrompts,
  setGenerationBest,
  setGenerationFavorite,
  setGenerationPinned,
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

const hasLegacyTable = (db: DatabaseSync) =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'saved_prompts'").get() !== undefined;

test('pinning flags a generation, shows it in the pinned list, and unpinning removes it', () => {
  const db = initDatabase(':memory:');
  const a = insertGeneration(db, params('a'), 'z-image', '/out/a.png');
  const b = insertGeneration(db, params('b'), 'z-image', '/out/b.png');
  assert.equal(a.pinned, false);

  setGenerationPinned(db, a.id, true);
  assert.equal(getGenerationById(db, a.id)?.pinned, true);
  assert.equal(getGenerationById(db, b.id)?.pinned, false);
  assert.deepEqual(listPinnedGenerations(db, 1).map((r) => r.id), [a.id]);

  setGenerationPinned(db, a.id, false);
  assert.equal(getGenerationById(db, a.id)?.pinned, false);
  assert.deepEqual(listPinnedGenerations(db, 1), []);
});

test('favoriting pins too, and un-favoriting leaves it pinned (favorite is the higher tier)', () => {
  const db = initDatabase(':memory:');
  const a = insertGeneration(db, params('a'), 'z-image', '/out/a.png');

  setGenerationFavorite(db, a.id, true);
  assert.equal(getGenerationById(db, a.id)?.favorite, true);
  assert.equal(getGenerationById(db, a.id)?.pinned, true);
  assert.deepEqual(listPinnedGenerations(db, 1).map((r) => r.id), [a.id]);

  setGenerationFavorite(db, a.id, false);
  assert.equal(getGenerationById(db, a.id)?.favorite, false);
  assert.equal(getGenerationById(db, a.id)?.pinned, true);
});

test('favoriting an already pinned item keeps its pin date, so its place under Prompts does not move', async () => {
  const db = initDatabase(':memory:');
  const a = insertGeneration(db, params('a'), 'z-image', '/out/a.png');
  const b = insertGeneration(db, params('b'), 'z-image', '/out/b.png');
  setGenerationPinned(db, a.id, true);
  await new Promise((resolve) => setTimeout(resolve, 5));
  setGenerationPinned(db, b.id, true);
  await new Promise((resolve) => setTimeout(resolve, 5));
  setGenerationFavorite(db, a.id, true, '/out/favorites/a.png');
  assert.deepEqual(listPinnedGenerations(db, 1).map((r) => r.id), [b.id, a.id]);
  assert.equal(getGenerationById(db, a.id)?.imagePath, '/out/favorites/a.png');
});

test('a favorite cannot be unpinned until it is un-favorited', () => {
  const db = initDatabase(':memory:');
  const a = insertGeneration(db, params('a'), 'z-image', '/out/a.png');
  setGenerationFavorite(db, a.id, true);
  assert.throws(() => setGenerationPinned(db, a.id, false), /always pinned/);
  assert.equal(getGenerationById(db, a.id)?.pinned, true);

  setGenerationFavorite(db, a.id, false);
  setGenerationPinned(db, a.id, false);
  assert.equal(getGenerationById(db, a.id)?.pinned, false);
});

test('Best needs a favorite, and removing Best leaves the favorite (and its pin)', () => {
  const db = initDatabase(':memory:');
  const a = insertGeneration(db, params('a'), 'z-image', '/out/a.png');
  assert.equal(a.best, false);
  assert.throws(() => setGenerationBest(db, a.id, true), /Favorite it first/);
  assert.equal(getGenerationById(db, a.id)?.best, false);

  setGenerationFavorite(db, a.id, true);
  setGenerationBest(db, a.id, true);
  const best = getGenerationById(db, a.id);
  assert.deepEqual([best?.best, best?.favorite, best?.pinned], [true, true, true]);

  setGenerationBest(db, a.id, false);
  const after = getGenerationById(db, a.id);
  assert.deepEqual([after?.best, after?.favorite, after?.pinned], [false, true, true]);
});

test('a best cannot be un-favorited or unpinned until its Best is removed', () => {
  const db = initDatabase(':memory:');
  const a = insertGeneration(db, params('a'), 'z-image', '/out/a.png');
  setGenerationFavorite(db, a.id, true);
  setGenerationBest(db, a.id, true);
  assert.throws(() => setGenerationFavorite(db, a.id, false), /always a favorite/);
  assert.throws(() => setGenerationPinned(db, a.id, false), /always pinned/);
  assert.deepEqual([getGenerationById(db, a.id)?.best, getGenerationById(db, a.id)?.favorite], [true, true]);

  setGenerationBest(db, a.id, false);
  setGenerationFavorite(db, a.id, false);
  assert.equal(getGenerationById(db, a.id)?.favorite, false);
});

test('the Best-only listing and count, and refs, carry only the best items', () => {
  const db = initDatabase(':memory:');
  const a = insertGeneration(db, params('a'), 'z-image', '/out/a.png');
  const b = insertGeneration(db, params('b', 2), 'z-image', '/out/b.png');
  insertGeneration(db, params('c', 3), 'z-image', '/out/c.png');
  setGenerationFavorite(db, a.id, true);
  setGenerationFavorite(db, b.id, true);
  setGenerationBest(db, b.id, true);

  assert.deepEqual(listGenerations(db, [], 'image', 10, null, false, 1, null, { best: true }).map((r) => r.id), [b.id]);
  assert.deepEqual(listGenerations(db, [], 'image', 10, null, true, 1).map((r) => r.id), [b.id, a.id]);
  assert.equal(countGenerations(db, [], false, 1, null, { best: true }).image, 1);
  assert.deepEqual(listGenerationRefs(db, [], 'image', false, 1, null, { best: true }).map((r) => [r.id, r.best]), [[b.id, true]]);
  assert.deepEqual(listGenerationRefs(db, [], 'image', true, 1).map((r) => [r.id, r.best]), [[b.id, true], [a.id, false]]);
});

test('a stack of one prompt is covered by its best, then a favorite, then a pin', () => {
  const db = initDatabase(':memory:');
  const pin = insertGeneration(db, params('same', 1), 'z-image', '/out/p.png');
  const fav = insertGeneration(db, params('same', 2), 'z-image', '/out/f.png');
  const best = insertGeneration(db, params('same', 3), 'z-image', '/out/b.png');
  const newest = insertGeneration(db, params('same', 4), 'z-image', '/out/n.png');
  setGenerationPinned(db, pin.id, true);
  setGenerationFavorite(db, fav.id, true);
  setGenerationFavorite(db, best.id, true);
  setGenerationBest(db, best.id, true);

  const stacks = listGenerations(db, [], 'image', 10, null, false, 1, null, { grouped: true });
  assert.equal(stacks.length, 1);
  assert.equal(stacks[0].id, best.id);
  assert.notEqual(stacks[0].id, newest.id);

  setGenerationBest(db, best.id, false);
  assert.equal(listGenerations(db, [], 'image', 10, null, false, 1, null, { grouped: true })[0].id, best.id, 'the newest favorite takes over');
  setGenerationFavorite(db, best.id, false);
  assert.equal(listGenerations(db, [], 'image', 10, null, false, 1, null, { grouped: true })[0].id, fav.id);
});

test('favorites from before favorites implied a pin get one when the database opens', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kvg-pin-')), 'fav.db');
  const first = initDatabase(file);
  const fav = insertGeneration(first, params('fav'), 'z-image', '/out/fav.png');
  const plain = insertGeneration(first, params('plain', 2), 'z-image', '/out/plain.png');
  // The state the old app could leave: a favorite that was never pinned.
  first.prepare('UPDATE generations SET favorite = 1 WHERE id = ?').run(fav.id);
  first.close();

  const db = initDatabase(file);
  assert.equal(getGenerationById(db, fav.id)?.pinned, true);
  assert.equal(getGenerationById(db, plain.id)?.pinned, false);
  db.close();
});

test('the most recently pinned item comes first, and re-pinning keeps its place', async () => {
  const db = initDatabase(':memory:');
  const a = insertGeneration(db, params('a'), 'z-image', '/out/a.png');
  const b = insertGeneration(db, params('b'), 'z-image', '/out/b.png');
  setGenerationPinned(db, a.id, true);
  await new Promise((resolve) => setTimeout(resolve, 5));
  setGenerationPinned(db, b.id, true);
  assert.deepEqual(listPinnedGenerations(db, 1).map((r) => r.id), [b.id, a.id]);

  await new Promise((resolve) => setTimeout(resolve, 5));
  setGenerationPinned(db, a.id, true); // already pinned: not moved to the front
  assert.deepEqual(listPinnedGenerations(db, 1).map((r) => r.id), [b.id, a.id]);
});

test("each workspace lists only its own pinned items, and the pinned group counts only the same workspace's", () => {
  const db = initDatabase(':memory:');
  const other = createWorkspace(db, 'Other').id;
  const a = insertGeneration(db, params('same'), 'z-image', '/out/a.png');
  const b = insertGeneration(db, params('same', 2), 'z-image', '/out/b.png', null, other);
  setGenerationPinned(db, a.id, true);
  setGenerationPinned(db, b.id, true);
  assert.deepEqual(listPinnedGenerations(db, 1).map((r) => r.id), [a.id]);
  assert.deepEqual(listPinnedGenerations(db, other).map((r) => r.id), [b.id]);
  assert.equal(countPinnedWithPrompt(db, 'same', 1), 1);
  assert.equal(countPinnedWithPrompt(db, 'same', other), 1);
});

test('deleting a pinned generation takes its pin with it, and selection refs report the pin', () => {
  const db = initDatabase(':memory:');
  const a = insertGeneration(db, params('a'), 'z-image', '/out/a.png');
  const b = insertGeneration(db, params('b'), 'z-image', '/out/b.png');
  setGenerationPinned(db, a.id, true);
  const refs = listGenerationRefs(db, ['wan22-i2v'], 'image', false, 1);
  assert.deepEqual(refs.map((r) => [r.id, r.pinned]).sort(), [[a.id, true], [b.id, false]].sort());

  db.prepare('DELETE FROM generations WHERE id = ?').run(a.id);
  assert.deepEqual(listPinnedGenerations(db, 1), []);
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
  assert.equal(record?.pinned, false);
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
  assert.equal(getGenerationById(db, old.id)?.pinned, false);
  assert.equal(getGenerationById(db, newest.id)?.pinned, true);
  // Newest saved prompt first, as the saved prompts were listed.
  assert.deepEqual(listPinnedGenerations(db, 1).map((r) => r.id), [other.id, newest.id]);
});

test('when several generations match a saved prompt, the newest one is pinned', () => {
  const db = initDatabase(':memory:');
  const older = insertGeneration(db, params('same', 1), 'z-image', '/out/older.png');
  const newer = insertGeneration(db, params('same', 2), 'z-image', '/out/newer.png');
  legacyTable(db, [{ name: 'x', prompt: 'same', at: '2026-01-01T00:00:00.000Z' }]);
  migrateSavedPrompts(db, null);
  assert.equal(getGenerationById(db, newer.id)?.pinned, true);
  assert.equal(getGenerationById(db, older.id)?.pinned, false);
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
