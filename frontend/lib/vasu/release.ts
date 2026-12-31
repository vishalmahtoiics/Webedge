import 'server-only';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export type Release = { version: string; android: string; url: string; megabytes: string };

/**
 * The Android app offered for download, or null when there is none yet.
 *
 * To release one, put `vasu.apk` in public/vasu/download with a `release.json`
 * beside it: {"version": "1.0", "android": "8"}. Both must be there, so the page
 * never offers a file that is not.
 */
export function currentRelease(): Release | null {
  const folder = join(process.cwd(), 'public/vasu/download');
  try {
    const { version, android } = JSON.parse(readFileSync(join(folder, 'release.json'), 'utf8')) as { version: string; android: string };
    const { size } = statSync(join(folder, 'vasu.apk'));
    return { version, android, url: '/vasu/download/vasu.apk', megabytes: (size / 1_000_000).toFixed(1) };
  } catch {
    return null;
  }
}
