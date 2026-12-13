import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { getGenerationById, initDatabase, insertGeneration } from './db';
import { applyBest, applyFavorite, FAVORITES_FOLDER } from './favorites';

/** Best: the tier above favorite, as the app's IPC handlers apply it (the flag and the file move together). */
const params = (prompt: string) => ({ prompt, width: 64, height: 64, seed: 1, steps: 4, cfg: 1 });

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kvg-best-'));
  const dirs = { images: path.join(dir, 'images'), videos: path.join(dir, 'videos'), gifs: path.join(dir, 'gifs'), legacy: path.join(dir, 'legacy') };
  fs.mkdirSync(dirs.images, { recursive: true });
  const db = initDatabase(':memory:');
  const file = path.join(dirs.images, 'a.png');
  fs.writeFileSync(file, 'bytes');
  const record = insertGeneration(db, params('a'), 'z-image', file);
  return { dir, dirs, db, file, record };
}

test('marking Best favorites and pins the item and moves its file into the favorites folder', () => {
  const { dir, dirs, db, file, record } = setup();
  try {
    const { imagePath } = applyBest(db, record.id, true, dirs, []);
    assert.equal(path.basename(path.dirname(imagePath)), FAVORITES_FOLDER);
    assert.ok(fs.existsSync(imagePath) && !fs.existsSync(file));
    const row = getGenerationById(db, record.id);
    assert.deepEqual([row?.best, row?.favorite, row?.pinned, row?.imagePath], [true, true, true, imagePath]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('removing Best leaves the item a favorite, with its file where it was', () => {
  const { dir, dirs, db, record } = setup();
  try {
    const marked = applyBest(db, record.id, true, dirs, []);
    const unmarked = applyBest(db, record.id, false, dirs, []);
    assert.equal(unmarked.imagePath, marked.imagePath);
    assert.ok(fs.existsSync(unmarked.imagePath));
    const row = getGenerationById(db, record.id);
    assert.deepEqual([row?.best, row?.favorite, row?.pinned], [false, true, true]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a best cannot be un-favorited: it is refused before its file moves', () => {
  const { dir, dirs, db, record } = setup();
  try {
    const { imagePath } = applyBest(db, record.id, true, dirs, []);
    assert.throws(() => applyFavorite(db, record.id, false, dirs, []), /Remove its Best first/);
    assert.ok(fs.existsSync(imagePath), 'the file is still in the favorites folder');
    assert.equal(getGenerationById(db, record.id)?.imagePath, imagePath);
    assert.equal(getGenerationById(db, record.id)?.favorite, true);

    applyBest(db, record.id, false, dirs, []);
    const back = applyFavorite(db, record.id, false, dirs, []);
    assert.equal(path.basename(path.dirname(back.imagePath)), 'images', 'once Best is removed it can leave the favorites folder');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('marking Best on an item that is already a favorite does not move the file again', () => {
  const { dir, dirs, db, record } = setup();
  try {
    const favorited = applyFavorite(db, record.id, true, dirs, []);
    const best = applyBest(db, record.id, true, dirs, []);
    assert.equal(best.imagePath, favorited.imagePath);
    assert.equal(getGenerationById(db, record.id)?.best, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a missing generation is reported, not silently ignored', () => {
  const { dir, dirs, db } = setup();
  try {
    assert.throws(() => applyBest(db, 9999, true, dirs, []), /no longer exists/);
    assert.throws(() => applyBest(db, 9999, false, dirs, []), /no longer exists/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
