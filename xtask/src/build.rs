use crate::{artifact, run};
use anyhow::{Context, Result, ensure};
use std::{fs, path::Path, process::Command};

#[derive(Debug, Clone, Copy)]
pub enum Profile {
    Local,
    Release,
}

pub fn package(profile: Profile) -> Result<tempfile::TempDir> {
    let dir = tempfile::tempdir_in(fs::canonicalize("target")?)?;
    artifact::stage(dir.path())?;
    let mut cmd = Command::new("plugin/node_modules/.bin/napi");
    cmd.arg("build");
    match profile {
        Profile::Release => {
            cmd.arg("--release");
        }
        Profile::Local => {
            cmd.env(
                "CARGO_PROFILE_DEV_DEBUG",
                std::env::var_os("CARGO_PROFILE_DEV_DEBUG").unwrap_or_else(|| "0".into()),
            );
        }
    }
    let status = cmd
        .args([
            "--platform",
            "--package-json-path",
            "plugin/package.json",
            "--output-dir",
        ])
        .arg(dir.path().join("native"))
        .args([
            "--js",
            "index.cjs",
            "--dts",
            "index.d.cts",
            "--",
            "--locked",
        ])
        .status()
        .context("cannot launch local napi CLI")?;
    ensure!(status.success(), "napi build failed");
    artifact::validate(dir.path())?;
    Ok(dir)
}

pub fn build() -> Result<()> {
    let root = Path::new("dist/dev");
    let staged = package(Profile::Local)?;
    fs::create_dir_all("dist")?;
    artifact::publish(staged, root)?;
    println!("Install from {}", root.canonicalize()?.display());
    Ok(())
}

pub fn pack() -> Result<()> {
    let dir = package(Profile::Release)?;
    let output = Path::new("dist/release");
    fs::create_dir_all(output)?;
    let destination = output.canonicalize()?;
    run(
        dir.path().to_str().context("invalid pack path")?,
        "npm",
        &[
            "pack",
            "--ignore-scripts",
            "--pack-destination",
            destination.to_str().context("invalid archive path")?,
        ],
    )
}
