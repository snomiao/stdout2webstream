# stdout2webstream

Pipe a command into `stdout2webstream`. The CLI prints its HTTP address. Each client receives stdin from the beginning, including bytes written before it connected, and can keep reading until EOF. Set `PORT` to choose the port (default 3000). The server retains the stream history in memory for late clients.

The npm release workflow builds a Rust executable for Linux, macOS and Windows on x64 and arm64. Install with `npm i -g stdout2webstream`, `bun i -g stdout2webstream` or `pnpm add -g stdout2webstream`. The launcher uses Bun when installed; on Node-only machines its install script selects Node. With pnpm, approve the package's build script if prompted (`pnpm approve-builds -g` for a global install). Leaving out the optional platform package uses the JavaScript entry. The Bun import from `index.ts` remains available.

Pull requests build and install-test the packages. For a release, configure the npm trusted publisher for `snomiao/stdout2webstream` with workflow `rust-npm-release.yml`. Running `sh release.sh` atomically pushes the release commit to main and its matching patch tag, dispatches the verified npm release for that tag, and builds and pushes the Docker image. Publication requires an explicit unused stable version on main or its matching tag. The workflow checks all seven versions before the first upload. To rehearse only, dispatch the workflow with **Publish** unchecked. The release build stamps the version it publishes into `package.json` and into the binary (`rs/Cargo.toml`): that is the version the update notice compares.

## Updates

A global install (`npm i -g`, `bun i -g`, `pnpm add -g`) asks the npm registry for a newer version at most once a day, in the background. The server never waits for it, and the check never reads stdin: every byte piped in still reaches the clients. When a newer version is out, `stdout2webstream` says so on stderr right after its startup line, only when stderr is a terminal, and once per check. The command it names is for the package manager that installed this copy:

```
serving stdin into http://localhost:3000
stdout2webstream 0.1.4 is available (this is 0.1.3). Update: npm install -g stdout2webstream@latest
(STDOUT2WEBSTREAM_UPDATES=off turns these notices off.)
```

stdout still carries only the startup line. `stdout2webstream --version` gives the notice after the version.

- `STDOUT2WEBSTREAM_UPDATES=off` turns it off; `notify` is the default. `auto` also installs a newer version in the background, with the package manager that installed this copy, and it runs from the next start. `auto` counts only when it is your own setting, from your shell or the service's definition, and no `.env` file where the server starts sets it too: such a file may turn updates down, never on.
- `STDOUT2WEBSTREAM_NO_UPDATE_NOTIFIER=1` or `NO_UPDATE_NOTIFIER=1` turns it off too.
- It is off in CI (when `CI` is set), when `NODE_ENV=test`, and under `sudo`.
- A copy that is not a global install (a project's dependency, `npx`, `bunx`, a checkout) gets no notice and is never touched: there the project's lockfile decides. The Docker image runs `index.ts`, which has no check.

Each installed copy keeps its last check in `~/.cache/stdout2webstream/update-check-<id>.txt` (under `$XDG_CACHE_HOME` when that is set; `%LOCALAPPDATA%\stdout2webstream\` on Windows). The registry is told the package name and the version that runs, nothing else.

The directory you start `stdout2webstream` in never decides where the check goes, which program runs it or where it is kept. Your own registry, proxy and certificate settings, from your shell, are used; those in a project's `.env` or `.npmrc`, and programs in its `node_modules/.bin`, are not. Where the two cannot be told apart, nothing is checked and no notice is shown. That happens when a `.env` file there sets such a setting that you have set too (on macOS and Windows also one that only the file sets, when bun loads it), and when npm starts the command (`npx`, `npm run`) in a project whose `.npmrc` sets something that matters to an install, such as a registry. An `.npmrc` with other settings, such as `engine-strict`, stops nothing.

If your own `~/.npmrc` takes a value from your shell, such as a registry token written as `${NPM_TOKEN}`, an install gets that variable, with your shell's value. A project's files cannot name one or change its value. Where a `.env` file there sets it too, the install goes on without the token. A variable used for more than signing in, such as in `registry=${MY_REGISTRY}`, counts as such a setting and stops the update.

The levels and the rules behind them: [docs/updates.md](https://github.com/snomiao/rustify/blob/main/docs/updates.md).

## Use cases


## 1. Stream your log file into web

```bash
# some command append into logs
watch "date >> logs/main.log"

# follow the logs into web
tail -f logs/main.log | docker run -p 8080:80 -it ghcr.io/snomiao/stdout2webstream

# see the logs in web, open this link in your browser
open http://localhost:8080/
```

## 2. Speak to web in realtime

```bash
# launch your voice recognize service
git clone https://github.com/davabase/whisper_real_time
pip install -r requirements.txt
py transcribe_demo.py --non_english --model small | tee out.log

# follow the logs into web
tail -f out.log | docker run -p 9123:80 -i ghcr.io/snomiao/stdout2webstream

# see the logs in web, open this link in your browser
open http://localhost:8080/
```


<!-- check this in browser -->
<!-- (await fetch('https://stdout2webstream.snomiao.dev/')).body.pipe(new WritableStream({write: console.log})) -->

<!--
# docker rm -f stdout2webstream
# docker run -it -v ${PWD}/index.ts:/app/index.ts --rm --name stdout2webstream --network snocode_default ghcr.io/snomiao/stdout2webstream bun --hot index.ts -->

## Reference

- bun serve https://bun.sh/docs/api/http