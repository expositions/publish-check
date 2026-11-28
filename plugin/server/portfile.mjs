// Shared locations: the publish-check home folder (~/.publish-check, or
// PUBLISH_CHECK_HOME) and the port file through which the hook relay finds the
// running server and its access token.
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { createHash } from 'node:crypto';

/** Base folder for run state, port files and the checklist library. Read on every call so tests can redirect it. */
export function homeDir() {
  return process.env.PUBLISH_CHECK_HOME ? path.resolve(process.env.PUBLISH_CHECK_HOME) : path.join(os.homedir(), '.publish-check');
}

export function portFile(projectDir) {
  let p = path.resolve(projectDir);
  if (process.platform === 'win32') p = p.toLowerCase(); // C:\x and c:\x are the same folder
  const key = createHash('sha1').update(p).digest('hex').slice(0, 12);
  return path.join(homeDir(), 'ports', `${key}.json`);
}

/** Writes a file readable only by the current user (0600; on Windows the user profile ACLs apply). */
export function writePrivate(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  try { fs.chmodSync(tmp, 0o600); } catch {}
  fs.renameSync(tmp, file);
}
