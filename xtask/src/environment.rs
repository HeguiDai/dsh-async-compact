use crate::run;
use anyhow::{Context, Result, bail, ensure};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::Command,
};

fn versions() -> Result<()> {
    let output = Command::new("cargo")
        .args(["metadata", "--locked", "--no-deps", "--format-version=1"])
        .output()?;
    ensure!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let metadata: Value = serde_json::from_slice(&output.stdout)?;
    let package = metadata["packages"]
        .as_array()
        .context("missing packages")?
        .iter()
        .find(|p| p["name"] == "async-compact")
        .context("missing async-compact")?;
    let version = package["version"]
        .as_str()
        .context("missing crate version")?;
    let npm: Value = serde_json::from_slice(&fs::read("plugin/package.json")?)?;
    let lock: Value = serde_json::from_slice(&fs::read("plugin/package-lock.json")?)?;
    for entry in [&npm, &lock, &lock["packages"][""]] {
        ensure!(
            entry["version"] == version,
            "Version mismatch: Cargo {version}, npm {}",
            entry["version"]
        );
    }
    Ok(())
}

pub fn prepare(format_only: bool) -> Result<fs::File> {
    fs::create_dir_all("target")?;
    // napi copies from the shared Cargo release output after cargo returns.
    let lock = fs::File::options()
        .create(true)
        .append(true)
        .open("target/xtask.lock")?;
    lock.lock()?;
    if !format_only {
        versions()?;
    }
    tools()?;
    Ok(lock)
}

fn tools() -> Result<()> {
    let manifest: Value = serde_json::from_slice(&fs::read("plugin/package.json")?)?;
    let mut hash = Sha256::new();
    hash.update(fs::read("plugin/package-lock.json")?);
    for key in [
        "dependencies",
        "devDependencies",
        "optionalDependencies",
        "overrides",
    ] {
        hash.update(serde_json::to_vec(&manifest[key])?);
    }
    let id = format!("{:x}", hash.finalize());
    let stamp = Path::new("plugin/node_modules/.xtask-deps");
    let installed = || {
        ["napi", "prettier", "playwright-core"]
            .iter()
            .all(|name| Path::new("plugin/node_modules/.bin").join(name).is_file())
    };
    if installed() && fs::read_to_string(stamp).is_ok_and(|old| old == id) {
        return Ok(());
    }
    run(
        "plugin",
        "npm",
        &[
            "ci",
            "--include=dev",
            "--ignore-scripts",
            "--no-audit",
            "--no-fund",
        ],
    )?;
    ensure!(installed(), "npm ci did not install all required tools");
    fs::write(stamp, id)?;
    Ok(())
}

fn is_dsh(root: &Path) -> bool {
    fs::read(root.join("package.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .is_some_and(|pkg| pkg["name"] == "@deepseek-ai/dsh")
}

pub fn dsh() -> Result<PathBuf> {
    if let Some(dir) = env::var_os("DSH_INSTALL_DIR").filter(|v| !v.is_empty()) {
        let root = PathBuf::from(dir);
        ensure!(
            is_dsh(&root),
            "Invalid DSH_INSTALL_DIR: {} (expected @deepseek-ai/dsh package root)",
            root.display()
        );
        return Ok(root.canonicalize()?);
    }
    for dir in env::split_paths(&env::var_os("PATH").unwrap_or_default()) {
        if let Ok(bin) = dir.join("dsh").canonicalize()
            && let Some(root) = bin.ancestors().skip(1).find(|dir| is_dsh(dir))
        {
            return Ok(root.to_owned());
        }
    }
    if let Ok(output) = Command::new("npm").args(["root", "-g"]).output()
        && output.status.success()
    {
        let root =
            Path::new(String::from_utf8_lossy(&output.stdout).trim()).join("@deepseek-ai/dsh");
        if is_dsh(&root) {
            return Ok(root.canonicalize()?);
        }
    }
    bail!(
        "Cannot find DSH via PATH or npm root -g. Set DSH_INSTALL_DIR to the installed @deepseek-ai/dsh package directory"
    )
}
