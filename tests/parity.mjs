import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const file = path => fileURLToPath(new URL(path, import.meta.url));
const name = process.platform === 'win32' ? 'stdout2webstream.exe' : 'stdout2webstream';
const binary = join(process.env.RUSTIFY_BIN_DIR ?? file('../rs/target/debug'), name);
for (const invocation of [['bun', file('../index.ts')], [binary], [process.execPath, file('../cli.mjs')]]) {
  execFileSync(process.execPath, [file('./stream.mjs'), ...invocation], { stdio: 'inherit' });
}
execFileSync(process.execPath, [file('./runtime-options.mjs'), binary], { stdio: 'inherit' });
// The update notice in each half (README "Updates").
execFileSync(process.execPath, ['--test', file('./updates.test.mjs')], { stdio: 'inherit' });
