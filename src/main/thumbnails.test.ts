import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { limitConcurrency, thumbnailFor, thumbnailWidth } from './thumbnails';
import { handleMediaRequest } from './mediaProtocol';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kv-thumbs-'));
  const picture = path.join(dir, 'out', 'a.png');
  fs.mkdirSync(path.dirname(picture));
  fs.writeFileSync(picture, Buffer.alloc(5000, 1));
  return { dir, picture, cache: path.join(dir, 'cache') };
}

test('only whole widths in range are accepted', () => {
  assert.equal(thumbnailWidth('800'), 800);
  assert.equal(thumbnailWidth('63'), null);
  assert.equal(thumbnailWidth('2049'), null);
  assert.equal(thumbnailWidth('80x'), null);
  assert.equal(thumbnailWidth(null), null);
});

test('a thumbnail is made once, kept, and made again when the picture changes', async () => {
  const { picture, cache } = setup();
  let made = 0;
  const resize = async () => {
    made++;
    return Buffer.from(`thumb${made}`);
  };
  const first = await thumbnailFor(picture, 800, cache, resize);
  assert.equal(first?.data.toString(), 'thumb1');
  assert.equal(first?.mime, 'image/jpeg');
  assert.equal((await thumbnailFor(picture, 800, cache, resize))?.data.toString(), 'thumb1', 'served from the cache');
  assert.equal(made, 1);
  assert.equal((await thumbnailFor(picture, 400, cache, resize))?.data.toString(), 'thumb2', 'another width is another copy');

  fs.writeFileSync(picture, Buffer.alloc(6000, 2));
  assert.equal((await thumbnailFor(picture, 800, cache, resize))?.data.toString(), 'thumb3', 'an edited picture gets a new copy');
  assert.deepEqual(fs.readdirSync(cache).filter((f) => f.endsWith('.part')), [], 'no half-written files are left');
});

test('what cannot or need not be shrunk is left to the original', async () => {
  const { dir, picture, cache } = setup();
  assert.equal(await thumbnailFor(picture, 800, cache, async () => null), null, 'already small');
  assert.equal(await thumbnailFor(picture, 800, cache, async () => { throw new Error('unreadable'); }), null);
  assert.equal(await thumbnailFor(path.join(dir, 'missing.png'), 800, cache, async () => Buffer.from('x')), null);
  const gif = path.join(dir, 'out', 'a.gif');
  fs.writeFileSync(gif, 'GIF89a');
  assert.equal(await thumbnailFor(gif, 800, cache, async () => Buffer.from('x')), null, 'an animated GIF is served as it is');
});

test('a ?w= request on the media protocol gets the small copy; without one, or with no copy to give, the file itself', async () => {
  const { dir, picture } = setup();
  const url = `kvimage://${encodeURIComponent(picture)}`;
  const allowed = [path.join(dir, 'out')];
  const thumb = async () => ({ data: Buffer.from('tiny'), mime: 'image/jpeg' });

  const small = await handleMediaRequest(new Request(`${url}?w=800`), allowed, new Set(), thumb);
  assert.equal(small.headers.get('content-type'), 'image/jpeg');
  assert.equal(await small.text(), 'tiny');

  const full = await handleMediaRequest(new Request(url), allowed, new Set(), thumb);
  assert.equal((await full.arrayBuffer()).byteLength, 5000);

  const none = await handleMediaRequest(new Request(`${url}?w=800`), allowed, new Set(), async () => null);
  assert.equal((await none.arrayBuffer()).byteLength, 5000, 'no copy: the original is served');

  const badWidth = await handleMediaRequest(new Request(`${url}?w=5`), allowed, new Set(), thumb);
  assert.equal((await badWidth.arrayBuffer()).byteLength, 5000);

  const outside = await handleMediaRequest(new Request(`kvimage://${encodeURIComponent(path.join(dir, 'x.png'))}?w=800`), allowed, new Set(), thumb);
  assert.equal(outside.status, 403, 'the folder rule still applies');
});

test('a video gets a poster, made once and kept; a clip with no poster is a 404, not the whole video', async () => {
  const { dir, cache } = setup();
  const clip = path.join(dir, 'out', 'a.mp4');
  fs.writeFileSync(clip, Buffer.alloc(8000, 3));
  let made = 0;
  const poster = async () => {
    made++;
    return Buffer.from('frame');
  };
  assert.equal((await thumbnailFor(clip, 480, cache, poster))?.data.toString(), 'frame');
  assert.equal((await thumbnailFor(clip, 480, cache, poster))?.data.toString(), 'frame');
  assert.equal(made, 1, 'the second ask is served from the cache');

  const allowed = [path.join(dir, 'out')];
  const url = `kvimage://${encodeURIComponent(clip)}`;
  const served = await handleMediaRequest(new Request(`${url}?w=480`), allowed, new Set(), (file, width) => thumbnailFor(file, width, cache, poster));
  assert.equal(served.headers.get('content-type'), 'image/jpeg');
  const none = await handleMediaRequest(new Request(`${url}?w=480`), allowed, new Set(), async () => null);
  assert.equal(none.status, 404, 'no poster: the card falls back to the video itself');
  const whole = await handleMediaRequest(new Request(url), allowed, new Set(), async () => null);
  assert.equal((await whole.arrayBuffer()).byteLength, 8000, 'a plain request still gets the video');
});

test('limitConcurrency runs at most that many at once and lets none starve', async () => {
  let running = 0;
  let peak = 0;
  const finished: number[] = [];
  const job = limitConcurrency(2, async (n: number) => {
    running++;
    peak = Math.max(peak, running);
    await new Promise((resolve) => setTimeout(resolve, 5));
    running--;
    finished.push(n);
    return n * 2;
  });
  const results = await Promise.all([1, 2, 3, 4, 5, 6].map((n) => job(n)));
  assert.deepEqual(results, [2, 4, 6, 8, 10, 12]);
  assert.equal(peak, 2);
  assert.equal(finished.length, 6);
  assert.equal(await job(7), 14, 'still works after the queue has drained');
});

test('a failing job frees its place', async () => {
  const job = limitConcurrency(1, async (fail: boolean) => {
    if (fail) throw new Error('boom');
    return 'ok';
  });
  await assert.rejects(job(true), /boom/);
  assert.equal(await job(false), 'ok');
});
