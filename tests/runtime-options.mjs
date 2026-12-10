import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const pkg = fileURLToPath(new URL('../', import.meta.url));
const binary = process.argv[2];
const cwd = mkdtempSync(join(tmpdir(), 'stream-options-'));
const reserved = createServer();
try {
  reserved.listen(0);
  await once(reserved, 'listening');
  const { port } = reserved.address();
  const env = {
    ...process.env, HOME: cwd, USERPROFILE: cwd, STDOUT2WEBSTREAM_PACKAGE_ROOT: pkg,
    RUSTIFY_HANDBACK_TRACE: '1',
  };
  for (const key of ['PORT', 'NODE_PORT', 'BUN_PORT', 'BUN_OPTIONS']) delete env[key];
  const run = options => {
    const child = spawnSync(binary, [], { cwd, env: { ...env, ...options }, timeout: 9000, encoding: 'utf8' });
    assert.ifError(child.error);
    assert.equal(child.status, 1, child.stderr);
    assert.match(child.stderr, new RegExp(`Failed to start server. Is port ${port} in use\\?`));
    return child.stderr;
  };
  assert.doesNotMatch(run({ PORT: String(port) }), /handed back/);
  assert.match(run({ BUN_OPTIONS: `--port=${port}` }), /rustify: handed back to the JavaScript/);
  console.log('PASS native occupied-port message and Bun-selected port hand-back');
} finally {
  reserved.close();
  rmSync(cwd, { recursive: true, force: true });
}
