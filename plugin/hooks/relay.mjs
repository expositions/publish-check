#!/usr/bin/env node
// Hook relay: forwards Claude Code hook events to the local publish-check
// server (live view + control). Silent no-op when the server is not running.
// The port file (owner-only) holds the port, the server's PID and its access token.
import fs from 'node:fs';
import { portFile } from '../server/portfile.mjs';

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', async () => {
  try {
    const ev = JSON.parse(input || '{}');
    const envDir = process.env.CLAUDE_PROJECT_DIR;
    const project = envDir && !envDir.includes('${') ? envDir : ev.cwd || process.cwd();
    const { port, pid, token } = JSON.parse(fs.readFileSync(portFile(project), 'utf8'));
    // stale port file (server crashed): never send tool data to whatever listens on that port now
    if (!Number.isInteger(port) || !token || !Number.isInteger(pid) || !alive(pid)) throw new Error('kein Server');
    const res = await fetch(`http://127.0.0.1:${port}/hook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Publish-Check-Token': token },
      body: JSON.stringify(ev),
      signal: AbortSignal.timeout(3000),
    });
    const j = await res.json();
    if (j.output) process.stdout.write(JSON.stringify(j.output));
  } catch {
    // server not running or unreachable – never block Claude Code
  }
  process.exit(0);
});
