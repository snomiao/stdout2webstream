#!/usr/bin/env bun
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';

if (process.argv.length === 3 && process.argv[2] === '--version') {
  const manifest = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
  console.log(manifest.version);
} else if (typeof Bun !== 'undefined') {
  const { default: serve } = await import('./index.ts');
  serve();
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
  });
}
