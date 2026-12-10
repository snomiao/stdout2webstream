import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const binary = process.argv[2];
const cwd = mkdtempSync(join(tmpdir(), 'stream-options-'));
// The test entry runs the real server, then exits on its own. On Windows the
// launcher waits for a child, and killing just the launcher leaves Bun running.
writeFileSync(join(cwd, 'package.json'), JSON.stringify({ name: 'stdout2webstream', engines: { node: '>=22' } }));
writeFileSync(join(cwd, 'cli.mjs'), [
  '#!/usr/bin/env bun',
  'setTimeout(() => process.exit(0), 500);',
  `await import(${JSON.stringify(new URL('../cli.mjs', import.meta.url).href)});`,
].join('\n'));

const reserved = createServer();
try {
  reserved.listen(0);
  await once(reserved, 'listening');
  const { port } = reserved.address();
  const env = {
    ...process.env, HOME: cwd, USERPROFILE: cwd, STDOUT2WEBSTREAM_PACKAGE_ROOT: cwd,
    RUSTIFY_HANDBACK_TRACE: '1',
  };
  for (const key of ['PORT', 'NODE_PORT', 'BUN_PORT', 'BUN_OPTIONS']) delete env[key];
  const run = options => {
    const child = spawnSync(binary, [], { cwd, env: { ...env, ...options }, timeout: 9000, encoding: 'utf8' });
    assert.ifError(child.error);
    return child;
  };

  const collision = run({ PORT: String(port) });
  assert.equal(collision.status, 1, collision.stdout + collision.stderr);
  assert.match(collision.stderr, new RegExp(`Failed to start server. Is port ${port} in use\\?`));
  assert.doesNotMatch(collision.stderr, /handed back/);

  const closed = once(reserved, 'close');
  reserved.close();
  await closed;
  const configured = run({ BUN_OPTIONS: `--port=${port}` });
  assert.equal(configured.status, 0, configured.stdout + configured.stderr);
  assert.match(configured.stderr, /rustify: handed back to the JavaScript/);
  assert.match(configured.stdout, new RegExp(`http://localhost:${port}(?:\\s|$)`));
  console.log('PASS native occupied-port message and Bun-selected port hand-back');
} finally {
  if (reserved.listening) reserved.close();
  rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
