import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// Every implementation reads a private pipe. No audio devices, system logs or
// fixed ports enter the comparison. The first client must see data before EOF.
const [command, ...args] = process.argv.slice(2);
assert(command, 'usage: node tests/stream.mjs <runtime or executable> [args]');
const home = await mkdtemp(join(tmpdir(), 'stdout2webstream-'));
const env = { ...process.env, HOME: home, USERPROFILE: home, BUN_PORT: '0' };
const server = spawn(command, args, { cwd: home, env, stdio: ['pipe', 'pipe', 'inherit'] });
const exited = once(server, 'exit');
const lines = createInterface({ input: server.stdout });
let timer;
const timedOut = new Promise((_, reject) => {
  timer = setTimeout(() => reject(new Error('stream parity timed out')), 45000);
});
async function verify() {
  const [address] = await once(lines, 'line');
  const match = address.match(/^serving stdin into http:\/\/localhost:(\d+)$/);
  assert(match, `unexpected startup line ${address}`);
  const port = match[1];
  const url = `http://127.0.0.1:${port}`;
  const prefix = Buffer.from([0, 10, 13, 255, 128, 3]);
  server.stdin.write(prefix);
  const first = await fetch(`${url}/any/path`);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('content-type'), 'text/event-stream');
  const reader = first.body.getReader();
  const observed = [];
  let consumed = 0;
  while (consumed < prefix.length) {
    const { value, done } = await reader.read();
    assert(!done); observed.push(value); consumed += value.length;
  }
  assert.deepEqual(Buffer.concat(observed), prefix);
  const second = await fetch(`${url}/?other`, { method: 'POST', body: 'request body' });
  // Bun.serve formerly closed an idle HTTP stream after ten seconds.
  await new Promise(resolve => setTimeout(resolve, 12000));
  const suffix = Buffer.alloc(130000, 0xe3);
  server.stdin.end(suffix);
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    observed.push(value);
  }
  const expected = Buffer.concat([prefix, suffix]);
  assert.deepEqual(Buffer.concat(observed), expected);
  assert.deepEqual(Buffer.from(await second.arrayBuffer()), expected);
  const late = await fetch(url);
  assert.deepEqual(Buffer.from(await late.arrayBuffer()), expected);
  const head = await fetch(url, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal((await head.arrayBuffer()).byteLength, 0);
}
try {
  await Promise.race([verify(), timedOut, exited.then(([code]) => { throw new Error(`server exited early (${code})`); })]);
  console.log('PASS live delivery, concurrent clients, binary replay and EOF');
} finally {
  clearTimeout(timer);
  lines.close(); server.kill();
  await exited;
  await rm(home, { recursive: true, force: true });
}
