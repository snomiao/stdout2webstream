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
    env, io,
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

#[tokio::main]
async fn main() -> io::Result<()> {
    if env::args_os()
        .skip(1)
        .eq([std::ffi::OsStr::new("--version")])
    {
        println!("{}", env!("CARGO_PKG_VERSION"));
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
    let app = Router::new().fallback(stream_stdin).with_state(service);
    axum::serve(listener, app).await
}
