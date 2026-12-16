use crate::{
    build::{Profile, package},
    run,
};
use anyhow::{Context, Result, ensure};
use std::{
    os::unix::process::CommandExt,
    path::Path,
    process::Command,
    sync::atomic::{AtomicBool, Ordering},
};

pub fn browser(dsh: &Path, mode: &str, profile: Option<&str>, lock: std::fs::File) -> Result<()> {
    // Keep TempDir guards alive until Node has stopped Chrome and the Host.
    static STOP: AtomicBool = AtomicBool::new(false);
    extern "C" fn interrupt(_: libc::c_int) {
        STOP.store(true, Ordering::Relaxed);
    }
    for signal in [libc::SIGINT, libc::SIGTERM, libc::SIGHUP] {
        // SAFETY: the handler only stores to a lock-free atomic; xtask exits after this task.
        let old = unsafe { libc::signal(signal, interrupt as *const () as libc::sighandler_t) };
        ensure!(old != libc::SIG_ERR, "cannot install signal handler");
    }
    let dir = package(Profile::Local)?;
    drop(lock);
    if STOP.load(Ordering::Relaxed) {
        return Ok(());
    }
    // Chrome's Unix socket path must fit in sockaddr_un even in deep checkouts.
    let root = tempfile::Builder::new().prefix("dsh-").tempdir_in("/tmp")?;
    let mut child = Command::new("node")
        .process_group(0)
        .env("TMPDIR", root.path())
        .env("DSH_INSTALL_DIR", dsh)
        .env("TEST_PACKAGE_DIR", dir.path())
        .env("TEST_WORK_DIR", root.path())
        .current_dir("plugin")
        .args(["tests/browser.mjs", mode])
        .args(profile)
        .spawn()
        .context("cannot launch browser runner")?;
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if STOP.swap(false, Ordering::Relaxed) {
            // SAFETY: this is our unreaped child, not a process group.
            unsafe {
                libc::kill(child.id() as libc::pid_t, libc::SIGTERM);
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    };
    root.close()?;
    dir.close()?;
    ensure!(status.success(), "Browser {mode}: {status}");
    Ok(())
}

pub fn tests(dsh: &Path) -> Result<()> {
    run(".", "cargo", &["test", "--locked", "--workspace"])?;
    let status = Command::new("node")
        .env("DSH_INSTALL_DIR", dsh)
        .current_dir("plugin")
        .args(["--test", "tests/profile.test.mjs"])
        .status()?;
    ensure!(status.success(), "Preview profile tests: {status}");
    for profile in [Profile::Local, Profile::Release] {
        let dir = package(profile)?;
        println!("Testing {profile:?} package");
        let status = Command::new("node")
            .env("DSH_INSTALL_DIR", dsh)
            .env("TEST_PACKAGE_DIR", dir.path())
            .current_dir("plugin")
            .args(["--test", "tests/integration.mjs"])
            .status()
            .context("cannot launch Node tests")?;
        ensure!(status.success(), "{profile:?} package tests: {status}");
    }
    Ok(())
}
