/**
 * A record of how each launch went (`startup.log` in the app's data folder), for a window that comes up blank: what
 * launched the app, how far startup got and when, what the window reported, and whether the page ever appeared. It also
 * holds the watch that notices a window still blank some seconds after it was made.
 *
 * Nothing here imports Electron, so it is tested without it. No prompt, picture or database content is ever written -
 * only paths, environment variable names, a few system folders, and errors.
 */
import * as fs from 'fs';
import * as path from 'path';

/** The log is moved aside (to `.old`) once it is this big, so it never grows without limit. */
export const MAX_LOG_BYTES = 1_000_000;

/** How long after the window is made the page must have appeared. A normal load takes a second or two. */
export const BLANK_AFTER_MS = 20_000;

/** How long the page is given to answer when asked whether it has appeared. */
export const ANSWER_WITHIN_MS = 3_000;

export type StartupLog = (message: string) => void;

/** Appends timestamped lines, each with the seconds since the log was opened. Never throws. */
export function createStartupLog(file: string, now: () => number = Date.now): StartupLog {
  const began = now();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (fs.statSync(file).size > MAX_LOG_BYTES) fs.renameSync(file, `${file}.old`);
  } catch {
    // No log yet, or it cannot be moved - neither is worth stopping the app for.
  }
  return (message) => {
    const at = now();
    try {
      fs.appendFileSync(file, `[${new Date(at).toISOString()}] [${process.pid}] +${((at - began) / 1000).toFixed(1)}s ${message}\n`);
    } catch {
      // A log that cannot be written is not worth stopping the app for.
    }
  };
}

export interface LaunchInfo {
  version: string;
  electron: string;
  execPath: string;
  argv: string[];
  cwd: string;
  parentPid: number;
  env: Record<string, string | undefined>;
}

/** The environment variables whose values are written; for every other one only the name is. */
const SHOWN_ENV = ['APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'USERPROFILE', 'SystemRoot'];

/** What differs between a launch from a shortcut and one from a terminal. */
export function describeLaunch(info: LaunchInfo): string {
  const shown = SHOWN_ENV.map((name) => `${name}=${info.env[name] ?? '(unset)'}`).join(' ');
  return [
    `launch: version ${info.version}, electron ${info.electron}`,
    `  exe: ${info.execPath}`,
    `  args: ${JSON.stringify(info.argv.slice(1))}`,
    `  working folder: ${info.cwd}`,
    `  parent process id: ${info.parentPid}`,
    `  ${shown}`,
    `  environment variable names: ${Object.keys(info.env).sort().join(', ')}`,
  ].join('\n');
}

/** The part of Electron's `webContents` used here. */
export interface WatchedContents {
  on(event: string, listener: (...args: any[]) => void): unknown;
  getURL(): string;
  isLoading(): boolean;
  isCrashed(): boolean;
  getOSProcessId(): number;
  executeJavaScript(code: string): Promise<unknown>;
}

const MAX_CONSOLE_LINES = 40;

function short(text: unknown): string {
  return String(text ?? '').slice(0, 600);
}

/** Writes down what the window reports while loading, and its errors afterwards. */
export function logWindowEvents(contents: WatchedContents, log: StartupLog): void {
  contents.on('did-start-navigation', (details: { url?: string; isMainFrame?: boolean }) => {
    if (details?.isMainFrame) log(`window: started loading ${short(details.url)}`);
  });
  contents.on('dom-ready', () => log(`window: page parsed (${short(contents.getURL())})`));
  contents.on('did-finish-load', () => log('window: finished loading'));
  for (const event of ['did-fail-load', 'did-fail-provisional-load']) {
    contents.on(event, (_e: unknown, code: number, description: string, url: string) => log(`window: ${event} ${code} ${short(description)} ${short(url)}`));
  }
  contents.on('preload-error', (_e: unknown, preload: string, error: Error) => log(`window: preload-error ${short(preload)}: ${short(error?.stack ?? error)}`));
  contents.on('render-process-gone', (_e: unknown, details: { reason?: string; exitCode?: number }) => log(`window: page process gone (${details?.reason}, exit ${details?.exitCode})`));
  contents.on('unresponsive', () => log('window: not responding'));
  contents.on('responsive', () => log('window: responding again'));
  let lines = 0;
  contents.on('console-message', (details: { level?: string; message?: string; sourceId?: string; lineNumber?: number }) => {
    if (details?.level !== 'error' || lines >= MAX_CONSOLE_LINES) return;
    lines++;
    log(`window console error: ${short(details.message)} (${short(details.sourceId)}:${details.lineNumber})`);
  });
}

/** True once the preload script ran and React drew something. A page that does not answer in time counts as not up. */
export async function isPageUp(contents: WatchedContents, answerWithinMs: number = ANSWER_WITHIN_MS): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), answerWithinMs);
  });
  const answer = contents
    .executeJavaScript(`typeof window.kvgenius === 'object' && !!(document.getElementById('root') && document.getElementById('root').childElementCount)`)
    .then(
      (up) => up === true,
      () => false
    );
  try {
    return await Promise.race([answer, late]);
  } finally {
    clearTimeout(timer);
  }
}

export interface BlankWatch {
  log: StartupLog;
  /** Called when the page has not appeared in time. */
  onBlank: () => void;
  delayMs?: number;
  answerWithinMs?: number;
}

/** Checks once, a while after the window is made, that the page appeared. Returns a way to call the check off. */
export function watchForBlankWindow(contents: WatchedContents, watch: BlankWatch): () => void {
  let cancelled = false;
  const timer = setTimeout(async () => {
    const up = await isPageUp(contents, watch.answerWithinMs);
    if (cancelled) return;
    if (up) {
      watch.log('window: page is up');
      return;
    }
    let state = '';
    try {
      state = `address ${short(contents.getURL()) || '(none)'}, loading ${contents.isLoading()}, crashed ${contents.isCrashed()}, page process id ${contents.getOSProcessId()}`;
    } catch (error) {
      state = `its state could not be read (${short(error)})`;
    }
    watch.log(`window: STILL BLANK ${(watch.delayMs ?? BLANK_AFTER_MS) / 1000}s after it was made - ${state}`);
    watch.onBlank();
  }, watch.delayMs ?? BLANK_AFTER_MS);
  timer.unref?.();
  return () => {
    cancelled = true;
    clearTimeout(timer);
  };
}

/** Notes when the main process was too busy to run for a while (that also holds up the window). Stops by itself. */
export function watchForStalls(log: StartupLog, { everyMs = 500, overMs = 2_000, forMs = 120_000, now = Date.now } = {}): void {
  const began = now();
  let last = began;
  const timer = setInterval(() => {
    const at = now();
    if (at - last - everyMs >= overMs) log(`main process was busy for ${((at - last) / 1000).toFixed(1)}s`);
    last = at;
    if (at - began >= forMs) clearInterval(timer);
  }, everyMs);
  timer.unref?.();
}
