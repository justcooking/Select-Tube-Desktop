use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;
use tokio::sync::watch;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[derive(Clone, Debug)]
pub enum SidecarState {
    Starting,
    Ready(u16),
    Unavailable,
}

struct RunningSidecar {
    child: Child,
    _stdin: Option<ChildStdin>,
}

impl Drop for RunningSidecar {
    fn drop(&mut self) {
        self._stdin.take();
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

pub struct SidecarManager {
    state_rx: watch::Receiver<SidecarState>,
    process: Mutex<Option<RunningSidecar>>,
    jar_path: Option<PathBuf>,
    java_path: Option<PathBuf>,
}

impl SidecarManager {
    pub fn spawn(app_data_dir: &Path) -> Self {
        let jar_path = find_sidecar_jar(app_data_dir);
        let java_path = find_java_binary();
        let (tx, rx) = watch::channel(SidecarState::Starting);

        let Some(jar) = jar_path.clone() else {
            let _ = tx.send(SidecarState::Unavailable);
            return Self {
                state_rx: rx,
                process: Mutex::new(None),
                jar_path,
                java_path,
            };
        };

        let Some(java) = java_path.clone() else {
            let _ = tx.send(SidecarState::Unavailable);
            return Self {
                state_rx: rx,
                process: Mutex::new(None),
                jar_path,
                java_path,
            };
        };

        let mut cmd = Command::new(&java);
        cmd.arg("-Xmx256m")
            .arg("-jar")
            .arg(&jar)
            .arg("--port")
            .arg("0")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());

        #[cfg(target_os = "windows")]
        {
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        match cmd.spawn() {
            Ok(mut child) => {
                let stdin = child.stdin.take();
                let stdout = child.stdout.take();

                if let Some(out) = stdout {
                    std::thread::spawn(move || {
                        let reader = BufReader::new(out);
                        let mut signaled = false;
                        for line in reader.lines().map_while(Result::ok) {
                            if !signaled {
                                if let Some(rest) = line.strip_prefix("READY_PORT=") {
                                    if let Ok(port) = rest.trim().parse::<u16>() {
                                        let _ = tx.send(SidecarState::Ready(port));
                                        signaled = true;
                                    }
                                }
                            }
                        }
                        if !signaled {
                            let _ = tx.send(SidecarState::Unavailable);
                        }
                    });
                } else {
                    let _ = tx.send(SidecarState::Unavailable);
                }

                Self {
                    state_rx: rx,
                    process: Mutex::new(Some(RunningSidecar {
                        child,
                        _stdin: stdin,
                    })),
                    jar_path,
                    java_path,
                }
            }
            Err(_) => {
                let _ = tx.send(SidecarState::Unavailable);
                Self {
                    state_rx: rx,
                    process: Mutex::new(None),
                    jar_path,
                    java_path,
                }
            }
        }
    }

    pub async fn wait_port(&self) -> Option<u16> {
        let mut rx = self.state_rx.clone();
        match *rx.borrow() {
            SidecarState::Ready(p) => return Some(p),
            SidecarState::Unavailable => return None,
            SidecarState::Starting => {}
        }

        let wait = async {
            while rx.changed().await.is_ok() {
                match *rx.borrow() {
                    SidecarState::Ready(p) => return Some(p),
                    SidecarState::Unavailable => return None,
                    SidecarState::Starting => {}
                }
            }
            None
        };

        tokio::time::timeout(Duration::from_secs(10), wait)
            .await
            .ok()
            .flatten()
    }

    pub fn current_port(&self) -> Option<u16> {
        match *self.state_rx.borrow() {
            SidecarState::Ready(p) => Some(p),
            _ => None,
        }
    }

    pub fn jar_path(&self) -> Option<&Path> {
        self.jar_path.as_deref()
    }

    pub fn java_available(&self) -> bool {
        self.java_path.is_some()
    }

    pub fn proxy_image_url(&self, raw_url: &str) -> String {
        if raw_url.starts_with("http://127.0.0.1:") {
            return raw_url.to_string();
        }
        if let Some(port) = self.current_port() {
            format!(
                "http://127.0.0.1:{}/proxy/image?url={}",
                port,
                percent_encode(raw_url)
            )
        } else {
            raw_url.to_string()
        }
    }

    pub fn shutdown(&self) {
        if let Ok(mut guard) = self.process.lock() {
            guard.take();
        }
    }
}

pub fn percent_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    for b in input.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => {
                out.push('%');
                out.push(hex_digit(b >> 4));
                out.push(hex_digit(b & 0x0F));
            }
        }
    }
    out
}

pub fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (from_hex(bytes[i + 1]), from_hex(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        } else if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn hex_digit(v: u8) -> char {
    match v {
        0..=9 => (b'0' + v) as char,
        _ => (b'A' + (v - 10)) as char,
    }
}

fn from_hex(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn find_sidecar_jar(app_data_dir: &Path) -> Option<PathBuf> {
    let mut candidates = Vec::new();

    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(dir) = exe_path.parent() {
            candidates.push(dir.join("extractor-sidecar-all.jar"));
            candidates.push(dir.join("bin").join("extractor-sidecar-all.jar"));
        }
    }

    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    candidates.push(manifest_dir.join("bin").join("extractor-sidecar-all.jar"));
    candidates.push(
        manifest_dir
            .join("..")
            .join("extractor-sidecar")
            .join("build")
            .join("libs")
            .join("extractor-sidecar-all.jar"),
    );
    candidates.push(app_data_dir.join("bin").join("extractor-sidecar-all.jar"));

    candidates.into_iter().find(|p| p.is_file())
}

fn find_java_binary() -> Option<PathBuf> {
    // 1. Prefer bundled slim JRE next to the executable (for zero-dependency Windows installs)
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for rel in &["bin/jre/bin", "jre/bin"] {
                let base = dir.join(rel);
                for name in &["java.exe", "java"] {
                    let candidate = base.join(name);
                    if candidate.is_file() {
                        return Some(candidate);
                    }
                }
            }
        }
    }

    if let Some(java_home) = std::env::var_os("JAVA_HOME") {
        let base = PathBuf::from(java_home).join("bin");
        for name in &["java.exe", "java"] {
            let candidate = base.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            for name in &["java.exe", "java"] {
                let candidate = dir.join(name);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }

    None
}
