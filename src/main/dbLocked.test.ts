import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BUSY_TIMEOUT_MS, initDatabase } from './db';

/** A copy of the app still holding the database (another connection with a write open) must make a starting copy wait, not fail with "database is locked". */

const HOLD_MS = 1500;

test('opening the database waits for another connection\'s write lock instead of failing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kvg-locked-'));
  const dbPath = path.join(dir, 'kvgenius.db');
  initDatabase(dbPath).close(); // a database that already exists, as for any second start
  // Another process takes the write lock and keeps it for a moment.
  const holder = spawn(
    process.execPath,
    [
      '-e',
      `const { DatabaseSync } = require('node:sqlite');
       const db = new DatabaseSync(process.argv[1]);
       db.exec('BEGIN IMMEDIATE');
       process.stdout.write('locked\\n');
       setTimeout(() => { db.exec('COMMIT'); db.close(); }, ${HOLD_MS});`,
      dbPath,
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] }
  );
  try {
    await new Promise<void>((resolve, reject) => {
      holder.stdout.once('data', () => resolve());
      holder.once('error', reject);
      holder.once('exit', (code) => reject(new Error(`holder exited early (${code})`)));
    });
    const started = Date.now();
    const db = initDatabase(dbPath);
    const waited = Date.now() - started;
    db.close();
    assert.ok(waited >= HOLD_MS / 3, `expected to wait for the lock, only waited ${waited} ms`);
  } finally {
    holder.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the wait for a lock is long enough to cover a slow start of the other copy', () => {
  assert.ok(BUSY_TIMEOUT_MS >= 10_000);
});
