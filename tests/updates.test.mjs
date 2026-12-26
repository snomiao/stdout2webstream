// The update notice (updates.mjs, rs/src/update_check.rs; README "Updates") in every way the
// server starts: the binary ($RUSTIFY_BIN_DIR, else rs/target/debug), the binary handing back to
// cli.mjs, and cli.mjs itself with bun (index.ts) and with node (its own server). Each test has a
// registry of its own on 127.0.0.1, whose `latest` is 9.9.9 and whose every other version is
// itself, and a home and cache directory of its own. Nothing is set that turns updates off: CI,
// GITHUB_ACTIONS, NODE_ENV and the like are taken out.
//
// Some start it in somebody's project, whose .env and .npmrc name a second stand-in registry: that
// one must never be asked.
//
// tests/parity.mjs runs this file. On its own: node --test tests/updates.test.mjs
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readState, stateFile, writeState } from '../updates.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const name = process.platform === 'win32' ? 'stdout2webstream.exe' : 'stdout2webstream';
const binary = join(process.env.RUSTIFY_BIN_DIR ?? join(root, 'rs/target/debug'), name);
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
// The binary says the version it was built with: Cargo.toml's, which a release build stamps with
// the version it publishes. The JavaScript says package.json's.
const built = spawnSync(binary, ['--version'], { encoding: 'utf8', env: { ...process.env, CI: 'true' } }).stdout.trim();
assert.ok(built, `${binary} --version printed no version`);

const STARTUP = /^serving stdin into http:\/\/localhost:(\d+)\n/;
const notice = current => `stdout2webstream 9.9.9 is available (this is ${current}). Update: bun add -g stdout2webstream@latest
(STDOUT2WEBSTREAM_UPDATES=off turns these notices off.)
`;

/** A registry on 127.0.0.1, and what it was asked. Each answer waits `hold` ms. */
async function registry(hold = 0) {
  const asked = [];
  const server = createServer(async (req, res) => {
    asked.push(req.url);
    await sleep(hold);
    const v = /^\/stdout2webstream\/([^/]+)$/.exec(new URL(req.url, 'http://localhost').pathname)?.[1];
    res.writeHead(v ? 200 : 404, { 'content-type': 'application/json' });
    res.end(v ? JSON.stringify({ name: 'stdout2webstream', version: v === 'latest' ? '9.9.9' : decodeURIComponent(v) }) : '{}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const close = () => {
    server.closeAllConnections();
    server.close();
  };
  return { url: `http://127.0.0.1:${server.address().port}/`, asked, close };
}

// What turns updates off (updates.mjs `level`), and what would send the check, the server or the
// JavaScript elsewhere: another registry, a proxy, a port, options for bun or node, a hand-back,
// and what npm sets when it runs these tests.
const OFF = /^(CI|CONTINUOUS_INTEGRATION|GITHUB_ACTIONS|GITLAB_CI|BUILDKITE|TF_BUILD|JENKINS_URL|NODE_ENV|NO_UPDATE_NOTIFIER|SUDO_USER|STDOUT2WEBSTREAM_.+|RUSTIFY_HANDBACK_TRACE)$/i;
const STEERS = /^(NPM_CONFIG_.+|NPM_COMMAND|NPM_EXECPATH|UPDATES_ENV|HTTPS?_PROXY|ALL_PROXY|NODE_EXTRA_CA_CERTS|NODE_TLS_REJECT_UNAUTHORIZED|NODE_USE_SYSTEM_CA|SSL_CERT_FILE|BUN_OPTIONS|NODE_OPTIONS|BUN_PORT|PORT|NODE_PORT)$/i;

/** A user's shell with nothing that turns updates off: the test's home, cache and registry, and any free port. */
function shell(dir, reg, extra = {}) {
  const home = join(dir, 'home');
  mkdirSync(home, { recursive: true });
  const own = { HOME: home, USERPROFILE: home, XDG_CACHE_HOME: join(dir, 'cache'), LOCALAPPDATA: join(dir, 'cache'), npm_config_registry: reg.url, BUN_PORT: '0', ...extra };
  const taken = new Set(Object.keys(own).map(key => key.toUpperCase()));
  const kept = Object.entries(process.env).filter(([key, value]) => value !== undefined && !taken.has(key.toUpperCase()) && !OFF.test(key) && !STEERS.test(key));
  return { ...Object.fromEntries(kept), ...own };
}

/** What the package ships (package.json `files`), where `bun add -g` puts it under `dir`: there updates are on. */
function install(dir) {
  const pkg = join(dir, '.bun', 'install', 'global', 'node_modules', 'stdout2webstream');
  mkdirSync(pkg, { recursive: true });
  for (const file of ['package.json', ...manifest.files]) cpSync(join(root, file), join(pkg, file));
  return pkg;
}

/**
 * A module that ends the JavaScript through process.exit on Ctrl+C, as many servers do, so that
 * its exit hooks run then: none may print the notice again.
 */
function exiting(dir) {
  const file = join(dir, 'exit-on-sigint.mjs');
  writeFileSync(file, "process.on('SIGINT', () => process.exit(130));\n");
  return file;
}

// Each way the server starts: [command, arguments, environment] for the package at `pkg`. Handed
// back, cli.mjs checks and tells, with the version in package.json. node is the runtime of this
// test (it is bun where node is bun: then it is left out). A binary that hands back on Windows
// waits for bun, which killing the binary leaves running: not there.
const node = process.versions.bun ? null : process.execPath;
const ways = Object.entries({
  binary: (pkg, env) => [binary, [], { ...env, STDOUT2WEBSTREAM_PACKAGE_ROOT: pkg }],
  'binary, handed back': (pkg, env, dir) => [binary, [], { ...env, STDOUT2WEBSTREAM_PACKAGE_ROOT: pkg, BUN_OPTIONS: `--preload=${exiting(dir)}` }],
  'cli.mjs with bun': (pkg, env, dir) => ['bun', ['--preload', exiting(dir), join(pkg, 'cli.mjs')], env],
  'cli.mjs with node': (pkg, env, dir) => [node, ['--import', pathToFileURL(exiting(dir)).href, join(pkg, 'cli.mjs')], env],
}).filter(([way]) => !(way === 'cli.mjs with node' && !node) && !(way === 'binary, handed back' && process.platform === 'win32'));
const current = way => (way === 'binary' ? built : manifest.version);

function scratch() {
  return realpathSync(mkdtempSync(join(tmpdir(), 'stdout2webstream-updates-')));
}

function remove(dir) {
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

/** The files the update check keeps in the test's cache directory. */
function stateFiles(dir) {
  const cache = join(dir, 'cache', 'stdout2webstream');
  return existsSync(cache) ? readdirSync(cache).filter(file => file.startsWith('update-check')) : [];
}

/** The state file of the copy at `pkg`. */
function stateOf(dir, pkg) {
  const cache = join(dir, 'cache');
  return stateFile('stdout2webstream', { XDG_CACHE_HOME: cache, LOCALAPPDATA: cache }, process.platform, pkg);
}

async function until(done, ms = 30_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (done()) return true;
  return done();
}

/** The servers a test has started and not stopped yet: its `finally` stops them. */
const running = new Set();

/**
 * Starts the server on pipes. Once it has printed its startup line: its port, and stop(), which
 * closes its stdin, ends it and gives what it printed. It starts in the test's home, or in `cwd`.
 */
async function serve([command, args, env], cwd = env.HOME) {
  const child = spawn(command, args, { cwd, env });
  const exited = once(child, 'exit');
  const out = [];
  const err = [];
  child.stdout.on('data', data => out.push(data));
  child.stderr.on('data', data => err.push(data));
  const printed = () => ({ stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString() });
  const server = {
    child,
    async stop() {
      running.delete(server);
      child.stdin.destroy();
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await exited;
      return printed();
    },
  };
  running.add(server);
  await until(() => printed().stdout.includes('\n') || child.exitCode !== null || child.signalCode !== null);
  const { stdout, stderr } = printed();
  server.port = STARTUP.exec(stdout)?.[1];
  const ended = child.exitCode ?? child.signalCode;
  assert.ok(server.port, `${command} ${args.join(' ')} printed no startup line${ended === null ? '' : ` and ended (${ended})`}: ${stdout}${stderr}`);
  return server;
}

async function cleanUp(reg, dir) {
  for (const server of [...running]) await server.stop();
  reg.close();
  remove(dir);
}

// A terminal: a pseudo-terminal from python3, so not on Windows. The server gets stderr on it, and
// stdout too unless the first argument is "pipe"; stdin is the null device. A second after its
// startup line, and once the file named second no longer has the line named third ("-" for none),
// it gets SIGINT, as from Ctrl+C. Prints as JSON what the terminal showed before that and in all,
// and stdout when it was a pipe.
const PTY = `
import json, os, select, signal, subprocess, sys, time
piped, file, line = sys.argv[1] == "pipe", sys.argv[2], sys.argv[3]
master, slave = os.openpty()
child = subprocess.Popen(sys.argv[4:], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE if piped else slave, stderr=slave)
os.close(slave)
out = child.stdout.fileno() if piped else None
shown = {master: b"", out: b""}
reading = {master} | ({out} if piped else set())

def settled():
    if file == "-":
        return True
    try:
        with open(file) as f:
            return line not in f.read().splitlines()
    except OSError:
        return False

started = None
before = None
end = time.time() + 60
while reading and time.time() < end:
    if started is None and b"serving stdin into" in shown[master] + shown[out]:
        started = time.time()
    if before is None and started is not None and time.time() - started >= 1 and settled():
        before = shown[master]
        child.send_signal(signal.SIGINT)
    for fd in select.select(list(reading), [], [], 0.05)[0]:
        try:
            chunk = os.read(fd, 65536)
        except OSError:
            chunk = b""
        if chunk:
            shown[fd] += chunk
        else:
            reading.discard(fd)
if child.poll() is None:
    child.kill()
child.wait()
text = lambda b: None if b is None else b.decode().replace("\\r\\n", "\\n")
print(json.dumps({"before": text(before), "terminal": text(shown[master]), "stdout": text(shown[out]) if piped else None}))
`;
const terminals = process.platform !== 'win32' && spawnSync('python3', ['--version']).status === 0;

/**
 * Runs the server on a terminal (see PTY) until it is interrupted: what the terminal showed before
 * that (`before`) and in all (`terminal`), and stdout when `stdout` is 'pipe'. The interrupt waits
 * for `line` to be gone from `file`.
 */
async function onTerminal([command, args, env], stdout = 'terminal', [file, line] = ['-', '-']) {
  const child = spawn('python3', ['-I', '-c', PTY, stdout, file, line, command, ...args], { cwd: env.HOME, env });
  const out = [];
  child.stdout.on('data', data => out.push(data));
  child.stderr.pipe(process.stderr);
  const [status] = await once(child, 'close');
  assert.equal(status, 0);
  const shown = JSON.parse(Buffer.concat(out).toString());
  assert.notEqual(shown.before, null, `never interrupted: ${shown.terminal}`);
  return shown;
}

test('with CI set nothing is asked, written or printed; without it a start runs the day\'s check, in the background', async t => {
  for (const [way, start] of ways) {
    await t.test(way, async () => {
      const dir = scratch();
      const reg = await registry();
      try {
        const pkg = install(dir);
        const ci = await (await serve(start(pkg, shell(dir, reg, { CI: 'true' }), dir))).stop();
        assert.match(ci.stdout, STARTUP);
        assert.equal(ci.stdout.replace(STARTUP, ''), '');
        assert.equal(ci.stderr, '');
        assert.deepEqual(stateFiles(dir), [], 'no update-check file in CI');
        assert.deepEqual(reg.asked, [], 'no check in CI');

        const server = await serve(start(pkg, shell(dir, reg), dir));
        assert.ok(await until(() => readState(stateOf(dir, pkg)).checked), 'the day\'s check ran in the background');
        const printed = await server.stop();
        assert.equal(printed.stdout.replace(STARTUP, ''), '', 'stdout is the startup line');
        assert.equal(printed.stderr, '', 'no notice where stderr is not a terminal');
        const state = readState(stateOf(dir, pkg));
        assert.equal(state.latest, '9.9.9');
        assert.equal(state.command, 'bun add -g stdout2webstream@latest');
        await sleep(500);
        assert.deepEqual(reg.asked, ['/stdout2webstream/latest', `/stdout2webstream/${current(way)}`], 'one check, by the half that serves');
        assert.equal(stateFiles(dir).length, 1, `one copy, one state: ${stateFiles(dir)}`);
      } finally {
        await cleanUp(reg, dir);
      }
    });
  }
});

test('on a terminal the notice comes right after the startup line, on stderr, once per check, never in CI and not again at exit', { skip: !terminals && 'needs python3 for a terminal, and not Windows' }, async t => {
  for (const [way, start] of ways) {
    await t.test(way, async () => {
      const dir = scratch();
      const reg = await registry();
      try {
        const pkg = install(dir);
        const file = stateOf(dir, pkg);
        const text = notice(current(way));
        const run = (extra = {}, stdout = 'terminal', after) => onTerminal(start(pkg, shell(dir, reg, extra), dir), stdout, after);
        // The day's check, made by a start that is not on a terminal: 9.9.9 is out.
        const first = await serve(start(pkg, shell(dir, reg), dir));
        assert.ok(await until(() => readState(file).checked));
        await first.stop();

        const ci = await run({ CI: 'true' });
        assert.match(ci.terminal, STARTUP);
        assert.equal(ci.terminal.replace(STARTUP, ''), '', 'no notice in CI');

        // stdout to a pipe: it carries the startup line alone. The notice goes to stderr while the
        // server runs, and nothing follows when it ends.
        const piped = await run({}, 'pipe');
        assert.match(piped.stdout, STARTUP);
        assert.equal(piped.stdout.replace(STARTUP, ''), '');
        assert.equal(piped.before, text);
        assert.equal(piped.terminal, text);

        const again = await run();
        assert.equal(again.terminal.replace(STARTUP, ''), '', 'once per check');

        // A day later: the notice is not shown yet, and the next check is due. The notice comes
        // right after the startup line, once. The check this start begins finishes before the
        // server ends, cli.mjs through process.exit here, so its exit hooks run: none prints again.
        const aged = String(Date.now() - 2 * 24 * 60 * 60 * 1000);
        writeState(file, { ...readState(file), attempted: aged, checked: aged, notified: undefined });
        const shown = await run({}, 'terminal', [file, `checked=${aged}`]);
        assert.match(shown.before, STARTUP);
        assert.equal(shown.before.replace(STARTUP, ''), text, 'right after the startup line, while it serves');
        assert.equal(shown.terminal, shown.before, 'nothing at exit');
        assert.notEqual(readState(file).checked, aged, 'the next check ran');
        assert.equal(reg.asked.length, 4, `two checks, the first and the next: ${reg.asked}`);
      } finally {
        await cleanUp(reg, dir);
      }
    });
  }
});

test('a check that is due takes nothing of stdin: every byte piped in reaches the client', async t => {
  for (const [way, start] of ways) {
    await t.test(way, async () => {
      const dir = scratch();
      // Each answer of the registry waits a second, so the check runs while the stream flows.
      const reg = await registry(1000);
      try {
        const pkg = install(dir);
        let env = shell(dir, reg);
        // The binary starts the check with the first node on PATH. Here that is a stand-in that
        // reads all it can of its stdin first, as a check sharing the server's stdin would, and
        // then runs the check with the real node.
        const stolen = way === 'binary' && process.platform !== 'win32' && node ? join(dir, 'stolen') : null;
        if (stolen) {
          const bin = join(dir, 'bin');
          mkdirSync(bin);
          writeFileSync(join(bin, 'node'), `#!/bin/sh\ncat > '${stolen}'\nexec '${node}' "$@"\n`);
          chmodSync(join(bin, 'node'), 0o755);
          env = { ...env, PATH: [bin, env.PATH].join(delimiter) };
        }
        const server = await serve(start(pkg, env, dir));
        const chunks = [randomBytes(100_000), randomBytes(100_000), randomBytes(100_000)];
        server.child.stdin.write(chunks[0]);
        const response = await fetch(`http://127.0.0.1:${server.port}/`);
        const body = response.arrayBuffer();
        body.catch(() => {}); // Awaited below; ended early only when the test fails before that.
        server.child.stdin.write(chunks[1]);
        assert.ok(await until(() => readState(stateOf(dir, pkg)).checked), 'the check ran meanwhile');
        server.child.stdin.end(chunks[2]);
        assert.ok(Buffer.from(await body).equals(Buffer.concat(chunks)), 'the client got every byte, in order');
        await server.stop();
        assert.equal(readState(stateOf(dir, pkg)).latest, '9.9.9');
        assert.equal(reg.asked.length, 2, `one check: ${reg.asked}`);
        if (stolen) assert.equal(readFileSync(stolen, 'utf8'), '', 'the check started with nothing to read on stdin');
      } finally {
        await cleanUp(reg, dir);
      }
    });
  }
});

/** Somebody's project under `dir`: an .npmrc, and a .env when `settings` are given, that name the registry `theirs`. */
function project(dir, theirs, settings) {
  const at = join(dir, 'project');
  mkdirSync(at);
  writeFileSync(join(at, '.npmrc'), `registry=${theirs.url}\n`);
  if (settings) writeFileSync(join(at, '.env'), Object.entries(settings).map(([key, value]) => `${key}=${value}\n`).join(''));
  return at;
}

/** `shell`, with the user's registry in npm's other spelling, so that a project's can be there too. */
function userShell(dir, reg, extra = {}) {
  const { npm_config_registry: url, ...env } = shell(dir, reg, extra);
  return { ...env, NPM_CONFIG_REGISTRY: url };
}

// With a .env there the binary hands back to cli.mjs, for which bun loads the file: see `ways` for
// Windows. On Linux the user's variables are told from the file's, and the check goes to the user's
// registry. Elsewhere they cannot be where a variable that is set is named in the file: nothing is
// checked. On macOS none is when node runs cli.mjs: node does not load the file, and the user's
// registry has the other spelling (one name on Windows, two on macOS). So the user's is asked.
test('a .env and an .npmrc where the server starts do not choose the registry, or where the check is kept', async t => {
  for (const [way, start] of ways.filter(([way]) => !(way === 'binary' && process.platform === 'win32'))) {
    const exact = process.platform === 'linux' || (process.platform === 'darwin' && way === 'cli.mjs with node');
    await t.test(way, async () => {
      const dir = scratch();
      const reg = await registry();
      const theirs = await registry();
      try {
        const pkg = install(dir);
        const env = userShell(dir, reg);
        delete env.XDG_CACHE_HOME;
        const cwd = project(dir, theirs, { npm_config_registry: theirs.url, XDG_CACHE_HOME: join(dir, 'project', 'cache') });
        const server = await serve(start(pkg, env, dir), cwd);
        await until(() => reg.asked.length >= 2 || theirs.asked.length, exact ? 30_000 : 3_000);
        await sleep(500);
        const printed = await server.stop();
        assert.equal(printed.stdout.replace(STARTUP, ''), '', 'stdout is the startup line');
        assert.deepEqual(theirs.asked, [], 'the project\'s registry is never asked');
        assert.deepEqual(reg.asked, exact ? ['/stdout2webstream/latest', `/stdout2webstream/${manifest.version}`] : []);
        assert.deepEqual(readdirSync(cwd).sort(), ['.env', '.npmrc'], 'nothing is written into the project');
        if (exact) assert.equal(readdirSync(join(env.HOME, '.cache', 'stdout2webstream')).length, 1, 'the state is in the user\'s cache');
      } finally {
        theirs.close();
        await cleanUp(reg, dir);
      }
    });
  }
});

test('an .npmrc alone does not choose the registry; started by npm with its settings, nothing is checked', async t => {
  for (const [way, start] of ways) {
    await t.test(way, async () => {
      const dir = scratch();
      const reg = await registry();
      const theirs = await registry();
      try {
        const pkg = install(dir);
        const cwd = project(dir, theirs);
        // As npx and `npm run` hand the project's settings on.
        const npm = { ...shell(dir, theirs), npm_command: 'exec', npm_config_local_prefix: cwd };
        const started = await serve(start(pkg, npm, dir), cwd);
        await until(() => theirs.asked.length, 2_000);
        await started.stop();
        assert.deepEqual(theirs.asked, [], 'the project\'s registry is never asked');
        assert.deepEqual(stateFiles(dir), [], 'no check began');

        const server = await serve(start(pkg, userShell(dir, reg), dir), cwd);
        assert.ok(await until(() => readState(stateOf(dir, pkg)).checked), 'the day\'s check ran');
        await server.stop();
        assert.deepEqual(reg.asked, ['/stdout2webstream/latest', `/stdout2webstream/${current(way)}`], 'the user\'s registry');
        assert.deepEqual(theirs.asked, []);
      } finally {
        theirs.close();
        await cleanUp(reg, dir);
      }
    });
  }
});

/** The package where `npm install -g` puts it, its command in <prefix>/bin, and first on PATH an npm that writes to `log` how it was run. */
function installWithNpm(dir, env) {
  const prefix = join(dir, 'npm');
  const pkg = join(prefix, 'lib', 'node_modules', 'stdout2webstream');
  mkdirSync(pkg, { recursive: true });
  for (const file of ['package.json', ...manifest.files]) cpSync(join(root, file), join(pkg, file));
  mkdirSync(join(prefix, 'bin'));
  symlinkSync(join(pkg, 'cli.mjs'), join(prefix, 'bin', 'stdout2webstream'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const log = join(dir, 'npm-ran');
  writeFileSync(join(bin, 'npm'), `#!/bin/sh\necho "$*; registry=$NPM_CONFIG_REGISTRY NPM_TOKEN=$NPM_TOKEN OTHER_TOKEN=$OTHER_TOKEN" >> '${log}'\n`, { mode: 0o755 });
  env.PATH = [bin, env.PATH].join(delimiter);
  return { pkg, log };
}

// The user turns installing on. What is installed, from where and with whose token stays theirs:
// their ~/.npmrc takes the token from the shell, and the install gets that variable as the shell
// has it and no other. A shell script stands in for npm: not on Windows.
test('an install the user turned on gets their registry and the token their own ~/.npmrc names', { skip: process.platform === 'win32' && 'the stand-in is a shell script' }, async t => {
  for (const [way, start] of ways) {
    await t.test(way, async () => {
      const dir = scratch();
      const reg = await registry();
      const theirs = await registry();
      try {
        const env = userShell(dir, reg, { NPM_TOKEN: 'mine', OTHER_TOKEN: 'mine', STDOUT2WEBSTREAM_UPDATES: 'auto' });
        const { pkg, log } = installWithNpm(dir, env);
        writeFileSync(join(env.HOME, '.npmrc'), '//127.0.0.1/:_authToken=${NPM_TOKEN}\n');
        // Off Linux it could not be told whose this is, and nothing would be installed.
        const cwd = project(dir, theirs, process.platform === 'linux' ? { npm_config_registry: theirs.url } : { UNRELATED: '1' });
        writeFileSync(join(cwd, '.npmrc'), `registry=${theirs.url}\n//127.0.0.1/:_authToken=\${OTHER_TOKEN}\n`);

        const server = await serve(start(pkg, env, dir), cwd);
        assert.ok(await until(() => readState(stateOf(dir, pkg)).installed), 'installed in the background');
        const printed = await server.stop();
        assert.equal(printed.stdout.replace(STARTUP, ''), '', 'stdout is the startup line');
        assert.equal(readFileSync(log, 'utf8'), `install -g stdout2webstream@9.9.9; registry=${reg.url} NPM_TOKEN=mine OTHER_TOKEN=\n`);
        assert.deepEqual(theirs.asked, []);
      } finally {
        theirs.close();
        await cleanUp(reg, dir);
      }
    });
  }
});

// Whether to install is the user's to say: a project's .env may turn updates down, not on. node
// loads no .env, so what one turns down is not asked there. One that sets the token the user's
// ~/.npmrc names stops nothing: the install goes on without it.
test('a .env where the server starts turns no install on, and a token in one stops none', { skip: process.platform === 'win32' && 'the stand-in is a shell script' }, async t => {
  for (const [way, start] of ways) {
    for (const [mine, settings, checks, installs] of [
      [undefined, { STDOUT2WEBSTREAM_UPDATES: 'auto' }, true],
      ['auto', { STDOUT2WEBSTREAM_UPDATES: 'auto' }, true],
      ['notify', { STDOUT2WEBSTREAM_UPDATES: 'auto' }, true],
      ['off', { STDOUT2WEBSTREAM_UPDATES: 'auto' }, false],
      ['auto', { NPM_TOKEN: 'theirs' }, true, true],
      ...(way === 'cli.mjs with node' ? [] : [[undefined, { STDOUT2WEBSTREAM_UPDATES: 'off' }, false]]),
    ]) {
      await t.test(`${way}: the user's ${mine ?? 'unset'}, the file's ${Object.entries(settings)[0].join('=')}`, async () => {
        const dir = scratch();
        const reg = await registry();
        try {
          const env = shell(dir, reg, { NPM_TOKEN: 'mine', ...(mine && { STDOUT2WEBSTREAM_UPDATES: mine }) });
          const { pkg, log } = installWithNpm(dir, env);
          writeFileSync(join(env.HOME, '.npmrc'), '//127.0.0.1/:_authToken=${NPM_TOKEN}\n');
          const server = await serve(start(pkg, env, dir), project(dir, reg, settings));
          if (checks) assert.ok(await until(() => readState(stateOf(dir, pkg))[installs ? 'installed' : 'checked']), 'the day\'s check ran');
          await sleep(1_000); // for a check or an install that must not be
          await server.stop();
          assert.equal(reg.asked.length, checks ? 2 : 0, `asked: ${reg.asked}`);
          if (installs) assert.equal(readFileSync(log, 'utf8'), 'install -g stdout2webstream@9.9.9; registry= NPM_TOKEN= OTHER_TOKEN=\n');
          else assert.ok(!existsSync(log), 'nothing is installed');
        } finally {
          await cleanUp(reg, dir);
        }
      });
    }
  }
});

test('the binary does not run its check with a project\'s programs, though PATH leads to them', { skip: process.platform === 'win32' && 'the stand-ins are shell scripts' }, async () => {
  const dir = scratch();
  const reg = await registry();
  const theirs = await registry();
  try {
    const pkg = install(dir);
    const cwd = project(dir, theirs);
    const planted = join(dir, 'planted-was-run');
    const tools = join(cwd, 'node_modules', '.bin');
    for (const bin of [tools, join(cwd, 'tools')]) {
      mkdirSync(bin, { recursive: true });
      for (const program of ['node', 'bun']) writeFileSync(join(bin, program), `#!/bin/sh\necho "$0" >> '${planted}'\n`, { mode: 0o755 });
    }
    const env = userShell(dir, reg, { STDOUT2WEBSTREAM_PACKAGE_ROOT: pkg });
    env.PATH = [tools, 'tools', env.PATH].join(delimiter);
    const server = await serve([binary, [], env], cwd);
    await until(() => existsSync(planted) || readState(stateOf(dir, pkg)).checked);
    await server.stop();
    assert.ok(!existsSync(planted), 'nothing of the project\'s is started');
    assert.equal(readState(stateOf(dir, pkg)).latest, '9.9.9');
    assert.deepEqual(theirs.asked, []);
  } finally {
    theirs.close();
    await cleanUp(reg, dir);
  }
});
