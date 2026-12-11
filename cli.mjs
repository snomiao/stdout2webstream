#!/usr/bin/env bun
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { onStart } from './updates.mjs';

// Update notices (updates.mjs; README "Updates"): at most one check a day, in
// the background, started with stdin, stdout and stderr ignored, so it never
// reads the stream. onStart prints the notice, if any, from a hook on the
// process's exit, the one exit hook it adds.
const exitHooks = process.listeners('exit');
onStart({ pkg: 'stdout2webstream', tool: 'stdout2webstream', from: import.meta.url, level: 'notify' });
const noticeHooks = process.listeners('exit').filter(hook => !exitHooks.includes(hook));
const version = process.argv.length === 3 && process.argv[2] === '--version';
// The server ends by a signal, which skips exit hooks. It shows the notice
// right after its startup line instead: once, and never at exit.
if (!version) for (const hook of noticeHooks) process.off('exit', hook);
const notice = () => noticeHooks.forEach(hook => hook());

if (version) {
  const manifest = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
  console.log(manifest.version);
} else if (typeof Bun !== 'undefined') {
  const { default: serve } = await import('./index.ts');
  serve();
  notice();
} else {
  // Node-only fallback when the optional native package was left out.
  let stdin = Readable.toWeb(process.stdin);
  const port = [process.env.BUN_PORT, process.env.PORT, process.env.NODE_PORT]
    .find(value => /^\d+$/.test(value ?? '') && Number(value) <= 65535);
  const server = createServer((_, response) => {
    const [retained, fork] = stdin.tee();
    stdin = retained;
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.flushHeaders();
    const reader = Readable.fromWeb(fork);
    reader.on('error', error => response.destroy(error));
    response.on('close', () => reader.destroy());
    reader.pipe(response);
  });
  server.listen(Number(port ?? 3000), () => {
    console.log(`serving stdin into http://localhost:${server.address().port}`);
    notice();
  });
}
