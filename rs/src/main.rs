use axum::{
    body::{Body, Bytes},
    extract::State,
    http::header,
    response::IntoResponse,
    Router,
};
use futures_util::stream;
use socket2::{Domain, Protocol, Socket, Type};
use std::{
    env,
    io::{self, Write},
    net::{Ipv4Addr, Ipv6Addr, SocketAddr},
    sync::Arc,
};
use tokio::{
    io::AsyncReadExt,
    net::TcpListener,
    sync::{watch, Notify},
};

#[allow(dead_code)]
#[rustfmt::skip]
mod js_fallback;
// Update notices (README "Updates"): the rustify updates template, copied
// unchanged. Unused here: `upgrade` and `is_upgrade`, as this command has
// none; `poll` and the `version_on_disk` it reads, which are for level U2;
// `remember_environment` and `mark`, for a binary that loads `.env` files into
// its own environment, which this one never does (it hands back to Bun where
// there is one); and `TEMPLATE`, which names the template version the file was
// copied from.
#[allow(dead_code)]
#[rustfmt::skip]
mod update_check;

// ReadableStream.tee() in the original retains the full prefix for the next
// subscriber. Keep each chunk once; every HTTP response has its own cursor.
#[derive(Default)]
struct History {
    chunks: Vec<Bytes>,
    error: Option<io::ErrorKind>,
}

#[derive(Clone)]
struct Service {
    updates: watch::Receiver<History>,
    first_request: Arc<Notify>,
}

async fn stream_stdin(State(service): State<Service>) -> impl IntoResponse {
    service.first_request.notify_one();
    let updates = service.updates;
    let chunks = stream::try_unfold((updates, 0), |(mut updates, index)| async move {
        loop {
            let (chunk, error) = {
                let history = updates.borrow_and_update();
                (history.chunks.get(index).cloned(), history.error)
            };
            if let Some(chunk) = chunk {
                return Ok(Some((chunk, (updates, index + 1))));
            }
            if let Some(error) = error {
                return Err(io::Error::from(error));
            }
            // Dropping the sole sender signals EOF. Re-check for data that
            // arrived between the last borrow and channel closure.
            if updates.changed().await.is_err() {
                return Ok(None);
            }
        }
    });
    (
        [(header::CONTENT_TYPE, "text/event-stream")],
        Body::from_stream(chunks),
    )
}

async fn read_stdin(updates: watch::Sender<History>) {
    let mut stdin = tokio::io::stdin();
    let mut buffer = [0; 32 * 1024];
    loop {
        match stdin.read(&mut buffer).await {
            Ok(0) => break,
            Ok(n) => updates
                .send_modify(|history| history.chunks.push(Bytes::copy_from_slice(&buffer[..n]))),
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => {
                updates.send_modify(|history| history.error = Some(error.kind()));
                break;
            }
        }
    }
}

// Bun accepts IPv4 and IPv6 clients on the same port where IPv6 is enabled.
fn bind(port: u16) -> io::Result<TcpListener> {
    let (socket, addr) = match Socket::new(Domain::IPV6, Type::STREAM, Some(Protocol::TCP))
        .and_then(|s| {
            s.set_only_v6(false)?;
            Ok(s)
        }) {
        Ok(s) => (s, SocketAddr::from((Ipv6Addr::UNSPECIFIED, port))),
        Err(_) => (
            Socket::new(Domain::IPV4, Type::STREAM, Some(Protocol::TCP))?,
            SocketAddr::from((Ipv4Addr::UNSPECIFIED, port)),
        ),
    };
    #[cfg(unix)]
    socket.set_reuse_address(true)?;
    socket.bind(&addr.into())?;
    socket.listen(128)?;
    socket.set_nonblocking(true)?;
    TcpListener::from_std(socket.into())
}

/// What update_check needs to know of this command (README "Updates").
fn update_config() -> update_check::Config<'static> {
    update_check::Config {
        tool: "stdout2webstream",
        package: "stdout2webstream",
        // Cargo.toml's version, which the release build stamps with the
        // version it publishes (rust-npm-release.yml's `version` input).
        current: env!("CARGO_PKG_VERSION"),
        // Absolute, since the check starts in the cache directory.
        root: js_fallback::package_root().map(|root| std::path::absolute(&root).unwrap_or(root)),
        level: update_check::Level::Notify,
        interval: update_check::DAY,
    }
}

#[tokio::main]
async fn main() -> io::Result<()> {
    if env::args_os()
        .skip(1)
        .eq([std::ffi::OsStr::new("--version")])
    {
        // The day's update check when it is due, and the notice (if any)
        // after the version.
        let update_notice = update_check::start(&update_config());
        println!("{}", env!("CARGO_PKG_VERSION"));
        let _ = io::stdout().flush();
        update_notice.finish();
        return Ok(());
    }
    // Let Bun interpret its own project and user configuration when installed
    // as an npm command. Those files can choose a port or preload other code.
    let project_config = [".env", ".env.local", "bunfig.toml"]
        .iter()
        .any(|name| std::path::Path::new(name).exists());
    let mode_config = env::var("NODE_ENV")
        .ok()
        .filter(|v| matches!(v.as_str(), "test" | "production" | "development"))
        .unwrap_or_else(|| "development".into());
    let home_config = env::var_os("HOME")
        .or_else(|| env::var_os("USERPROFILE"))
        .is_some_and(|home| std::path::PathBuf::from(home).join(".bunfig.toml").exists());
    if (env::var_os("BUN_OPTIONS").is_some()
        || project_config
        || std::path::Path::new(&format!(".env.{mode_config}")).exists()
        || home_config)
        && js_fallback::package_root().is_some()
    {
        js_fallback::run("cli.mjs");
    }
    // The day's update check when it is due, in the background, started with
    // stdin, stdout and stderr on the null device: it never reads the stream.
    // Here, after the hand-back: a server handed back gets its check from
    // cli.mjs. The JavaScript takes this process over, and a check started
    // before that would never be reaped, a zombie for as long as it serves.
    let update_notice = update_check::start(&update_config());
    let port = ["BUN_PORT", "PORT", "NODE_PORT"]
        .into_iter()
        .find_map(|name| {
            env::var(name)
                .ok()
                .and_then(|value| value.parse::<u16>().ok())
        })
        .unwrap_or(3000);
    let listener = match bind(port) {
        Ok(listener) => listener,
        Err(error) if error.kind() == io::ErrorKind::AddrInUse => {
            eprintln!("Failed to start server. Is port {port} in use?");
            std::process::exit(1);
        }
        Err(error) => return Err(error),
    };
    let (updates, history) = watch::channel(History::default());
    let first_request = Arc::new(Notify::new());
    let service = Service {
        updates: history,
        first_request: first_request.clone(),
    };
    tokio::spawn(async move {
        // Like the original tee, wait for a reader before draining the pipe.
        first_request.notified().await;
        read_stdin(updates).await;
    });
    println!(
        "serving stdin into http://localhost:{}",
        listener.local_addr()?.port()
    );
    // The notice (if any) right after the startup line, on stderr. A server
    // ends by a signal, never reaching the end of the command where it would
    // otherwise go. `finish` takes `update_notice`, so it comes only once.
    let _ = io::stdout().flush();
    update_notice.finish();
    let app = Router::new().fallback(stream_stdin).with_state(service);
    axum::serve(listener, app).await
}
