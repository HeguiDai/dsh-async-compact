use anyhow::{Context, Result, ensure};
use rustix::fs::{CWD, RenameFlags, renameat_with};
use serde_json::Value;
use std::{fs, path::Path};

const SOURCES: &[&str] = &[
    "index.js",
    "client.js",
    "README.md",
    "cordis.patch.yml",
    "icon.svg",
    "locale/en.json",
    "locale/zh.json",
];
const NATIVE: &[&str] = &[
    "native/async-compact.linux-x64-gnu.node",
    "native/index.d.cts",
    "native/index.cjs",
];

pub fn stage(dir: &Path) -> Result<()> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../plugin");
    for subdir in ["locale", "native"] {
        fs::create_dir(dir.join(subdir))?;
    }
    for file in SOURCES {
        let bytes = fs::read(root.join(file)).with_context(|| file.to_string())?;
        if file.ends_with(".json") {
            serde_json::from_slice::<Value>(&bytes).with_context(|| file.to_string())?;
        }
        fs::write(dir.join(file), bytes)?;
    }
    let mut package: Value = serde_json::from_slice(&fs::read(root.join("package.json"))?)?;
    let fields = package
        .as_object_mut()
        .context("invalid package manifest")?;
    fields.remove("devDependencies");
    fields.remove("napi");
    fs::write(
        dir.join("package.json"),
        serde_json::to_vec_pretty(&package)?,
    )?;
    Ok(())
}

// Only exchange a complete runtime package; never discard unrelated files or links.
pub fn validate(dir: &Path) -> Result<()> {
    validate_layout(dir, false)
}

fn validate_layout(dir: &Path, legacy: bool) -> Result<()> {
    let mut dirs = vec![
        (dir.to_owned(), if legacy { 10 } else { 8 }),
        (dir.join("locale"), 2),
        (dir.join("native"), 3),
    ];
    let mut extra = vec!["package.json"];
    if legacy {
        dirs.push((dir.join("host"), 1));
        extra.extend(["service.js", "host/host.js"]);
    }
    for (path, count) in dirs {
        ensure!(
            path.symlink_metadata()?.is_dir() && fs::read_dir(&path)?.count() == count,
            "unexpected package directory: {}",
            path.display()
        );
    }
    for file in SOURCES.iter().chain(NATIVE).chain(&extra) {
        let meta = dir
            .join(file)
            .symlink_metadata()
            .with_context(|| file.to_string())?;
        ensure!(
            meta.is_file() && meta.len() > 0,
            "missing or invalid {file}"
        );
    }
    let package: Value = serde_json::from_slice(&fs::read(dir.join("package.json"))?)?;
    ensure!(
        package["name"] == "dsh-async-compact"
            && package["exports"]["."] == "./index.js"
            && package["exports"]["./client"] == "./client.js"
            && package.get("devDependencies").is_none()
            && package.get("napi").is_none(),
        "unexpected package manifest"
    );
    Ok(())
}

pub fn publish(stage: tempfile::TempDir, path: &Path) -> Result<()> {
    validate(stage.path())?;
    if path.try_exists()? {
        // Only the previous dist/dev may still contain the split Host modules.
        validate_layout(path, path.join("service.js").try_exists()?)
            .with_context(|| format!("refusing to replace {}", path.display()))?;
        // Linux: publish the whole tree at once. Dropping stage unlinks the old
        // tree, without ever truncating an inode mapped by a running Host.
        renameat_with(CWD, stage.path(), CWD, path, RenameFlags::EXCHANGE)?;
    } else {
        renameat_with(CWD, stage.path(), CWD, path, RenameFlags::NOREPLACE)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::Read, os::unix::fs::symlink};

    fn candidate(root: &Path, bytes: &[u8]) -> Result<tempfile::TempDir> {
        let dir = tempfile::tempdir_in(root)?;
        stage(dir.path())?;
        for name in NATIVE {
            fs::write(dir.path().join(name), bytes)?;
        }
        Ok(dir)
    }

    #[test]
    fn exchange_preserves_open_files_and_rejects_bad_candidates() -> Result<()> {
        let root = tempfile::tempdir()?;
        let dest = root.path().join("local");
        publish(candidate(root.path(), b"A")?, &dest)?;
        let path = dest.join(NATIVE[0]);
        let mut original = fs::File::open(&path)?;
        assert!(publish(candidate(root.path(), b"")?, &dest).is_err());
        assert_eq!(fs::read(&path)?, b"A");
        publish(candidate(root.path(), b"B")?, &dest)?;
        let mut previous = String::new();
        original.read_to_string(&mut previous)?;
        assert_eq!(previous, "A");
        assert_eq!(fs::read(path)?, b"B");
        Ok(())
    }

    #[test]
    fn refuses_links_and_foreign_files() -> Result<()> {
        let root = tempfile::tempdir()?;
        let dir = candidate(root.path(), b"A")?;
        let dest = root.path().join("local");
        symlink(dir.path(), &dest)?;
        assert!(publish(candidate(root.path(), b"B")?, &dest).is_err());
        let extra = dir.path().join("notes");
        fs::write(&extra, b"keep")?;
        assert!(publish(candidate(root.path(), b"B")?, dir.path()).is_err());
        assert_eq!(fs::read(extra)?, b"keep");
        Ok(())
    }
}
