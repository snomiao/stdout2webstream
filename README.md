# stdout2webstream

Pipe a command into `stdout2webstream`. The CLI prints its HTTP address. Each client receives stdin from the beginning, including bytes written before it connected, and can keep reading until EOF. Set `PORT` to choose the port (default 3000). The server retains the stream history in memory for late clients.

The npm release workflow builds a Rust executable for Linux, macOS and Windows on x64 and arm64. Install with `npm i -g stdout2webstream`, `bun i -g stdout2webstream` or `pnpm add -g stdout2webstream`. The launcher uses Bun when installed; on Node-only machines its install script selects Node. With pnpm, approve the package's build script if prompted (`pnpm approve-builds -g` for a global install). Leaving out the optional platform package uses the JavaScript entry. The Bun import from `index.ts` remains available.

Pull requests build and install-test the packages. For a release, configure the npm trusted publisher for `snomiao/stdout2webstream` with workflow `rust-npm-release.yml`. Running `sh release.sh` atomically pushes the release commit to main and its matching patch tag, dispatches the verified npm release for that tag, and builds and pushes the Docker image. Publication requires an explicit unused stable version on main or its matching tag. The workflow checks all seven versions before the first upload. To rehearse only, dispatch the workflow with **Publish** unchecked.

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