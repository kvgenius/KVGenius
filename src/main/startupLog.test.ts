import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { MAX_LOG_BYTES, WatchedContents, createStartupLog, describeLaunch, isPageUp, logWindowEvents, watchForBlankWindow } from './startupLog';

function tempFile(): { dir: string; file: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kvg-startlog-'));
  return { dir, file: path.join(dir, 'startup.log') };
}

function fakeContents(answer: () => Promise<unknown>): WatchedContents & EventEmitter {
  return Object.assign(new EventEmitter(), {
    getURL: () => '',
    isLoading: () => true,
    isCrashed: () => false,
    getOSProcessId: () => 42,
    executeJavaScript: answer,
  });
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('the log appends lines and moves a full log aside', () => {
  const { dir, file } = tempFile();
  try {
    fs.writeFileSync(file, 'x'.repeat(MAX_LOG_BYTES + 1));
    const log = createStartupLog(file);
    log('first');
    log('second');
    assert.ok(fs.existsSync(`${file}.old`));
    const lines = fs.readFileSync(file, 'utf-8').trim().split('\n');
    assert.equal(lines.length, 2);
    assert.match(lines[0], /\+0\.\ds first$/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a log that cannot be written does not stop the app', () => {
  const { dir } = tempFile();
  try {
    createStartupLog(dir)('a folder cannot be appended to'); // must not throw
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the launch description shows names of every environment variable but values of only a few', () => {
  const text = describeLaunch({ version: '1', electron: '2', execPath: 'app.exe', argv: ['app.exe', '--x'], cwd: 'here', parentPid: 7, env: { TEMP: 'T:\\tmp', SECRET_TOKEN: 'hunter2' } });
  assert.ok(text.includes('SECRET_TOKEN') && !text.includes('hunter2'));
  assert.ok(text.includes('TEMP=T:\\tmp') && text.includes('["--x"]') && text.includes('parent process id: 7'));
});

test('window errors are written down, other console lines are not', () => {
  const lines: string[] = [];
  const contents = fakeContents(async () => true);
  logWindowEvents(contents, (m) => lines.push(m));
  contents.emit('console-message', { level: 'info', message: 'chatter' });
  contents.emit('console-message', { level: 'error', message: 'script failed to run', sourceId: 'bundle', lineNumber: 2 });
  contents.emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', 'file:///index.html');
  assert.equal(lines.length, 2);
  assert.match(lines[0], /script failed to run/);
  assert.match(lines[1], /ERR_FILE_NOT_FOUND/);
});

test('a page counts as up only when it says so in time', async () => {
  assert.equal(await isPageUp(fakeContents(async () => true), 50), true);
  assert.equal(await isPageUp(fakeContents(async () => false), 50), false);
  assert.equal(await isPageUp(fakeContents(() => Promise.reject(new Error('gone'))), 50), false);
  assert.equal(await isPageUp(fakeContents(() => new Promise(() => {})), 50), false);
});

test('a window still blank is reported once and handed to the recovery; a working one is left alone', async () => {
  for (const up of [false, true]) {
    const lines: string[] = [];
    let recovered = 0;
    watchForBlankWindow(fakeContents(async () => up), { log: (m) => lines.push(m), onBlank: () => recovered++, delayMs: 10, answerWithinMs: 50 });
    await wait(80);
    assert.equal(recovered, up ? 0 : 1);
    assert.match(lines.join('\n'), up ? /page is up/ : /STILL BLANK .*page process id 42/);
  }
});

test('a check that was called off does nothing', async () => {
  let recovered = 0;
  const cancel = watchForBlankWindow(fakeContents(async () => false), { log: () => {}, onBlank: () => recovered++, delayMs: 10 });
  cancel();
  await wait(40);
  assert.equal(recovered, 0);
});
