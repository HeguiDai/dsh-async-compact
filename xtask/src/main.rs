mod artifact;
mod build;
mod environment;
mod test;

use anyhow::{Context, Result, bail, ensure};
use std::{env, path::Path, process::Command};

const HELP: &str = "cargo xtask <task>
  build        Stage a development package in dist/dev
  fmt          Format Rust and JS
  check        Check versions, formatting, Clippy and JS syntax
  test         Run Rust tests and local/release package integration tests
  test --ui [--headed]  Run isolated Chrome UI tests only
  preview [--profile NAME]  Open disposable DSH; --profile imports models, API keys and DeepSeek login
  pack         Create a standalone archive in dist/release";

fn main() -> Result<()> {
    env::set_current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join(".."))?;
    let args: Vec<_> = env::args().skip(1).collect();
    let args: Vec<_> = args.iter().map(String::as_str).collect();
    match args.as_slice() {
        [] | ["help" | "-h" | "--help"] => println!("{HELP}"),
        ["fmt"] => {
            let _lock = environment::prepare(true)?;
            format_sources(true)?;
        }
        ["preview"]
        | ["preview", "--profile", _]
        | ["test", "--ui"]
        | ["test", "--ui", "--headed"] => {
            let dsh = environment::dsh()?;
            let lock = environment::prepare(false)?;
            syntax()?;
            let (mode, profile) = match args.as_slice() {
                ["preview", "--profile", name] => ("preview", Some(*name)),
                ["preview"] => ("preview", None),
                ["test", "--ui", "--headed"] => ("headed", None),
                _ => ("headless", None),
            };
            test::browser(&dsh, mode, profile, lock)?;
        }
        ["test"] => {
            let dsh = environment::dsh()?;
            let _lock = environment::prepare(false)?;
            syntax()?;
            test::tests(&dsh)?;
        }
        [task @ ("build" | "check" | "pack")] => {
            let _lock = environment::prepare(false)?;
            syntax()?;
            match *task {
                "build" => build::build()?,
                "pack" => build::pack()?,
                _ => check()?,
            }
        }
        _ => bail!("Invalid arguments: {}\n{HELP}", args.join(" ")),
    }
    Ok(())
}

fn run(dir: &str, program: &str, args: &[&str]) -> Result<()> {
    let status = Command::new(program)
        .current_dir(dir)
        .args(args)
        .status()
        .with_context(|| format!("Cannot launch {program} in {dir}"))?;
    ensure!(status.success(), "{program} {}: {status}", args.join(" "));
    Ok(())
}

fn format_sources(write: bool) -> Result<()> {
    let mut args = vec!["fmt", "--all"];
    if !write {
        args.push("--check");
    }
    run(".", "cargo", &args)?;
    let mode = if write { "--write" } else { "--check" };
    run(
        "plugin",
        "./node_modules/.bin/prettier",
        &[mode, "*.js", "tests/**/*.mjs"],
    )
}

fn check() -> Result<()> {
    format_sources(false)?;
    run(
        ".",
        "cargo",
        &[
            "clippy",
            "--locked",
            "--workspace",
            "--all-targets",
            "--all-features",
            "--",
            "-D",
            "warnings",
        ],
    )?;
    run("plugin", "node", &["--check", "tests/integration.mjs"])?;
    run("plugin", "node", &["--check", "tests/browser.mjs"])?;
    run("plugin", "node", &["--check", "tests/profile.mjs"])?;
    run("plugin", "node", &["--check", "tests/credentials.mjs"])?;
    run("plugin", "node", &["--check", "tests/ui.mjs"])
}

fn syntax() -> Result<()> {
    for file in ["index.js", "client.js"] {
        run("plugin", "node", &["--check", file])?;
    }
    Ok(())
}
