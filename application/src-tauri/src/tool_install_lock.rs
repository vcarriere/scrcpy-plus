use std::fs::{ self, File, OpenOptions, TryLockError };
use std::path::Path;

const LOCK_FILE: &str = ".tool-install.lock";
const BUSY: &str = "Another SCRCPY+ instance is changing managed tools. Wait for that operation to finish and try again.";
const INVALID: &str = "The managed-tool lock must be an ordinary empty file in a normal application-data directory.";

// Keep the file in place after closing it: unlinking a locked inode could let
// another process create a different file and acquire a second, unrelated lock.
// File::try_lock is stable since Rust 1.89; closing this handle releases it.
pub(crate) struct Guard { _file: File }

fn linked(metadata: &fs::Metadata) -> bool {
  #[cfg(windows)]
  {
    use std::os::windows::fs::MetadataExt;
    if metadata.file_attributes() & 0x400 != 0 { return true; }
  }
  metadata.file_type().is_symlink()
}

fn normal_directory(path: &Path) -> Result<(), String> {
  for directory in path.ancestors() {
    match fs::symlink_metadata(directory) {
      Ok(metadata) if linked(&metadata) || !metadata.is_dir() => return Err(INVALID.into()),
      Ok(_) => {},
      Err(error) if error.kind() == std::io::ErrorKind::NotFound => {},
      Err(error) => return Err(format!("Could not inspect the managed-tool lock directory: {}", error)),
    }
  }
  Ok(())
}

fn normal_file(metadata: &fs::Metadata) -> Result<(), String> {
  if linked(metadata) || !metadata.is_file() || metadata.len() != 0 { return Err(INVALID.into()); }
  #[cfg(unix)]
  {
    use std::os::unix::fs::MetadataExt;
    if metadata.nlink() != 1 { return Err(INVALID.into()); }
  }
  Ok(())
}

fn check_opened(base: &Path, path: &Path, file: &File) -> Result<(), String> {
  normal_directory(base)?;
  let named = fs::symlink_metadata(path).map_err(|_| INVALID)?;
  let opened = file.metadata().map_err(|_| INVALID)?;
  normal_file(&named)?;
  normal_file(&opened)?;
  #[cfg(unix)]
  {
    use std::os::unix::fs::MetadataExt;
    if named.dev() != opened.dev() || named.ino() != opened.ino() { return Err(INVALID.into()); }
  }
  Ok(())
}

pub(crate) fn acquire(base: &Path) -> Result<Guard, String> {
  normal_directory(base)?;
  fs::create_dir_all(base).map_err(|error| format!("Could not create the managed-tool lock directory: {}", error))?;
  normal_directory(base)?;
  let path = base.join(LOCK_FILE);
  for _ in 0..8 {
    let mut options = OpenOptions::new();
    options.read(true).write(true);
    #[cfg(windows)]
    {
      use std::os::windows::fs::OpenOptionsExt;
      // FILE_FLAG_OPEN_REPARSE_POINT opens the final component itself. Sharing
      // read/write, without FILE_SHARE_DELETE, prevents replacement while held.
      options.custom_flags(0x00200000).share_mode(3);
    }
    match fs::symlink_metadata(&path) {
      Ok(metadata) => normal_file(&metadata)?,
      Err(error) if error.kind() == std::io::ErrorKind::NotFound => { options.create_new(true); },
      Err(error) => return Err(format!("Could not inspect the managed-tool lock: {}", error)),
    }
    let file = match options.open(&path) {
      Ok(file) => file,
      Err(error) if [std::io::ErrorKind::NotFound, std::io::ErrorKind::AlreadyExists].contains(&error.kind()) => continue,
      Err(error) => return Err(format!("Could not open the managed-tool lock: {}", error)),
    };
    check_opened(base, &path, &file)?;
    match file.try_lock() {
      Ok(()) => {},
      Err(TryLockError::WouldBlock) => return Err(BUSY.into()),
      Err(TryLockError::Error(error)) => return Err(format!("Could not acquire the managed-tool lock: {}", error)),
    }
    check_opened(base, &path, &file)?;
    return Ok(Guard { _file: file });
  }
  Err("The managed-tool lock changed while opening it. Its files were preserved; try again.".into())
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::io::{ Read, Write };
  use std::path::PathBuf;
  use std::process::{ Child, Command, Stdio };
  use std::time::{ Duration, Instant };

  struct TestDirectory(PathBuf);
  impl TestDirectory {
    fn new() -> Self {
      let nonce = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
      let path = std::env::temp_dir().canonicalize().unwrap().join(format!("scrcpy-plus-tool-lock-{}-{}", std::process::id(), nonce));
      fs::create_dir(&path).unwrap(); Self(path)
    }
  }
  impl Drop for TestDirectory {
    fn drop(&mut self) {
      if self.0.canonicalize().ok().and_then(|path| path.parent().map(Path::to_path_buf)) == std::env::temp_dir().canonicalize().ok() {
        let _ = fs::remove_dir_all(&self.0);
      }
    }
  }

  struct Fixture(Child);
  impl Fixture {
    fn start(base: &Path, mode: &str) -> Self {
      let mut command = Command::new(std::env::current_exe().unwrap());
      command.args(["--ignored", "--exact", "tool_install_lock::tests::tool_lock_subprocess_fixture", "--nocapture"])
        .env("SCRCPY_PLUS_TEST_TOOL_LOCK_BASE", base).env("SCRCPY_PLUS_TEST_TOOL_LOCK_MODE", mode)
        .stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null());
      #[cfg(windows)]
      { use std::os::windows::process::CommandExt; command.creation_flags(0x08000000); }
      Self(command.spawn().unwrap())
    }
    fn ready(&mut self, base: &Path) {
      let deadline = Instant::now() + Duration::from_secs(5);
      while !base.join(".tool-lock-test-ready").is_file() {
        assert!(self.0.try_wait().unwrap().is_none(), "The isolated lock holder exited before acquiring its lease.");
        assert!(Instant::now() < deadline, "The isolated lock holder did not become ready.");
        std::thread::sleep(Duration::from_millis(10));
      }
    }
    fn finish(&mut self) {
      let deadline = Instant::now() + Duration::from_secs(8);
      loop {
        if let Some(status) = self.0.try_wait().unwrap() { assert!(status.success(), "The isolated lock fixture failed."); return; }
        assert!(Instant::now() < deadline, "The isolated lock fixture did not finish.");
        std::thread::sleep(Duration::from_millis(10));
      }
    }
  }
  impl Drop for Fixture {
    fn drop(&mut self) {
      if !matches!(self.0.try_wait(), Ok(Some(_))) { let _ = self.0.kill(); }
      let _ = self.0.wait();
    }
  }

  fn old_files(base: &Path) -> Vec<(PathBuf, &'static [u8])> {
    vec![
      (base.join("adb/37.0.3/platform-tools/adb.exe"), b"existing ADB runtime fixture"),
      (base.join("adb/37.0.3/.scrcpy-plus-adb.json"), b"existing receipt fixture"),
      (base.join("scrcpy/v1.0/package/scrcpy.exe"), b"existing scrcpy runtime fixture"),
    ]
  }

  #[test]
  fn separate_process_contention_preserves_runtimes_and_release_keeps_the_lock_file() {
    let base = TestDirectory::new();
    for (path, bytes) in old_files(&base.0) { fs::create_dir_all(path.parent().unwrap()).unwrap(); fs::write(path, bytes).unwrap(); }
    let guard = acquire(&base.0).unwrap();
    Fixture::start(&base.0, "mutations").finish();
    for (path, bytes) in old_files(&base.0) { assert_eq!(fs::read(path).unwrap(), bytes); }
    drop(guard);
    assert_eq!(fs::metadata(base.0.join(LOCK_FILE)).unwrap().len(), 0);
    Fixture::start(&base.0, "acquire").finish();
    assert!(base.0.join(LOCK_FILE).is_file());
  }

  #[test]
  fn lock_releases_when_the_other_process_finishes_or_is_terminated() {
    for terminate in [false, true] {
      let base = TestDirectory::new();
      let mut holder = Fixture::start(&base.0, "hold"); holder.ready(&base.0);
      assert_eq!(acquire(&base.0).err().unwrap(), BUSY);
      if terminate { holder.0.kill().unwrap(); holder.0.wait().unwrap(); }
      else { holder.0.stdin.take().unwrap().write_all(b"x").unwrap(); holder.finish(); }
      let _next = acquire(&base.0).unwrap();
      assert!(base.0.join(LOCK_FILE).is_file());
    }
  }

  #[test]
  fn invalid_lock_files_and_ordinary_file_ancestors_are_preserved() {
    let base = TestDirectory::new();
    let path = base.0.join(LOCK_FILE); fs::write(&path, b"foreign file contents").unwrap();
    assert!(acquire(&base.0).is_err());
    assert_eq!(fs::read(path).unwrap(), b"foreign file contents");
    let ancestor = base.0.join("ordinary-file"); fs::write(&ancestor, b"keep ancestor").unwrap();
    assert!(acquire(&ancestor.join("child")).is_err());
    assert_eq!(fs::read(ancestor).unwrap(), b"keep ancestor");
  }

  #[cfg(windows)]
  #[test]
  fn a_held_lock_file_cannot_be_deleted_or_renamed() {
    let base = TestDirectory::new(); let guard = acquire(&base.0).unwrap();
    let path = base.0.join(LOCK_FILE);
    assert!(fs::remove_file(&path).is_err());
    assert!(fs::rename(&path, base.0.join("replacement")).is_err());
    drop(guard);
    let _next = acquire(&base.0).unwrap();
  }

  #[cfg(unix)]
  #[test]
  fn symbolic_and_hard_links_cannot_redirect_the_lock() {
    use std::os::unix::fs::symlink;
    let base = TestDirectory::new(); let outside = TestDirectory::new();
    let foreign = outside.0.join("foreign"); fs::write(&foreign, b"").unwrap();
    symlink(&foreign, base.0.join(LOCK_FILE)).unwrap();
    assert!(acquire(&base.0).is_err());
    fs::remove_file(base.0.join(LOCK_FILE)).unwrap();
    fs::hard_link(&foreign, base.0.join(LOCK_FILE)).unwrap();
    assert!(acquire(&base.0).is_err());
    assert_eq!(fs::metadata(foreign).unwrap().len(), 0);
  }

  #[test]
  #[ignore = "Isolated subprocess fixture; requires its explicitly supplied disposable test directory and mode"]
  fn tool_lock_subprocess_fixture() {
    let base = PathBuf::from(std::env::var_os("SCRCPY_PLUS_TEST_TOOL_LOCK_BASE").expect("Select the disposable lock-test directory."));
    match std::env::var("SCRCPY_PLUS_TEST_TOOL_LOCK_MODE").unwrap().as_str() {
      "acquire" => { let _guard = acquire(&base).unwrap(); },
      "hold" => {
        let _guard = acquire(&base).unwrap();
        fs::write(base.join(".tool-lock-test-ready"), b"ready").unwrap();
        std::io::stdin().read_exact(&mut [0; 1]).unwrap();
      },
      "mutations" => {
        let platform = match std::env::consts::OS { "windows" => "win", "linux" => "linux", "macos" => "darwin", _ => panic!("Unsupported fixture host") };
        let release = crate::tool_catalog::Release { version: "37.0.3".into(), url: format!("https://dl.google.com/android/repository/platform-tools_r37.0.3-{}.zip", platform),
          release_url: String::new(), checksum: "0".repeat(64), checksum_type: "sha256".into(), size: 1 };
        assert_eq!(crate::adb_installer::download(&base, &release).unwrap_err(), BUSY);
        assert_eq!(crate::adb_installer::restore(&base, "37.0.3").unwrap_err(), BUSY);
        assert_eq!(crate::adb_installer::compact_inactive(&base, &[]).unwrap_err(), BUSY);
        let release = crate::tool_catalog::Release { version: "v1.0".into(), url: "https://github.com/Genymobile/scrcpy/releases/download/v1.0/package.zip".into(), ..release };
        assert_eq!(crate::downloader::download_verified(&base, &release).unwrap_err(), BUSY);
        for (path, bytes) in old_files(&base) { assert_eq!(fs::read(path).unwrap(), bytes); }
      },
      _ => panic!("Unknown lock fixture mode"),
    }
  }
}
