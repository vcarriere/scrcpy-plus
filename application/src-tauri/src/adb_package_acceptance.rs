use crate::{ adb_installer, tool_catalog };
use serde_json::json;
use sha2::{ Digest, Sha256 };
use std::collections::BTreeMap;
use std::fs;
use std::io::{ Cursor, Read };
use std::path::{ Path, PathBuf };
use std::time::{ Instant, SystemTime, UNIX_EPOCH };

struct Directory { path: PathBuf, parent: PathBuf }

impl Directory {
  fn new() -> Self {
    let parent = std::env::temp_dir().canonicalize().unwrap();
    let nonce = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
    let path = parent.join(format!("scrcpy-plus-sdk-acceptance-{}-{}", std::process::id(), nonce));
    fs::create_dir(&path).unwrap();
    assert_eq!(path.canonicalize().unwrap().parent(), Some(parent.as_path()));
    Self { path, parent }
  }
}

impl Drop for Directory {
  fn drop(&mut self) {
    // Remove only this disposable root, after resolving it within the chosen
    // temporary directory. A replaced/rebound path is left for investigation.
    if self.path.canonicalize().ok().is_some_and(|path| path == self.path && path.parent() == Some(self.parent.as_path())) {
      let _ = fs::remove_dir_all(&self.path);
    }
  }
}

fn files(root: &Path) -> BTreeMap<PathBuf, (u64, String)> {
  fn visit(root: &Path, directory: &Path, output: &mut BTreeMap<PathBuf, (u64, String)>) {
    for entry in fs::read_dir(directory).unwrap() {
      let path = entry.unwrap().path();
      let metadata = fs::symlink_metadata(&path).unwrap();
      assert!(!metadata.file_type().is_symlink());
      #[cfg(windows)]
      { use std::os::windows::fs::MetadataExt; assert_eq!(metadata.file_attributes() & 0x400, 0); }
      if metadata.is_dir() { visit(root, &path, output); }
      else {
        assert!(metadata.is_file() && metadata.len() <= 256 * 1024 * 1024 && output.len() < 4096);
        let bytes = fs::read(&path).unwrap();
        assert_eq!(bytes.len() as u64, metadata.len());
        let digest: String = Sha256::digest(&bytes).iter().map(|byte| format!("{:02x}", byte)).collect();
        output.insert(path.strip_prefix(root).unwrap().to_path_buf(), (metadata.len(), digest));
      }
    }
  }
  let mut output = BTreeMap::new();
  visit(root, root, &mut output);
  output
}

#[cfg(windows)]
#[test]
#[ignore = "Inspects headers from publisher-checksum-verified official SDK bytes in memory only; never executes or installs binaries"]
fn inspect_official_adb_package_headers() {
  assert_eq!(std::env::var("SCRCPY_PLUS_TEST_ADB_DOWNLOAD").as_deref(), Ok("1"));
  let releases = tool_catalog::adb_releases().unwrap();
  let release = releases.first().unwrap();
  let bytes = adb_installer::download_bytes(release).unwrap();
  let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
  let mut headers = Vec::new();
  for name in ["adb.exe", "AdbWinApi.dll", "AdbWinUsbApi.dll"] {
    let mut entry = archive.by_name(&format!("platform-tools/{}", name)).unwrap();
    let mut header = Vec::new(); entry.by_ref().take(16384).read_to_end(&mut header).unwrap();
    assert!(header.starts_with(b"MZ"));
    let offset = u32::from_le_bytes(header[60..64].try_into().unwrap()) as usize;
    assert_eq!(header.get(offset..offset + 4), Some(b"PE\0\0".as_slice()));
    let machine = u16::from_le_bytes(header[offset + 4..offset + 6].try_into().unwrap());
    let optional_magic = u16::from_le_bytes(header[offset + 24..offset + 26].try_into().unwrap());
    headers.push(json!({ "name": name, "pe_offset": offset, "machine": format!("0x{:04x}", machine), "optional_magic": format!("0x{:04x}", optional_magic) }));
  }
  println!("{}", json!({ "version": release.version, "url": release.url, "official_checksum_verified": true, "executed": false, "headers": headers }));
}

#[cfg(windows)]
#[test]
#[ignore = "Downloads the full official SDK into a disposable directory and benchmarks real compression/restore; runs --version only, never starts ADB or changes selected tools"]
fn full_official_adb_package_compresses_and_restores() {
  assert_eq!(std::env::var("SCRCPY_PLUS_TEST_ADB_DOWNLOAD").as_deref(), Ok("1"));
  let report = PathBuf::from(std::env::var("SCRCPY_PLUS_TEST_ADB_FULL_PACKAGE_REPORT").expect("Choose a task-owned acceptance report path."));
  assert!(report.is_absolute() && report.parent().is_some_and(Path::is_dir));
  let root = Directory::new();
  let releases = tool_catalog::adb_releases().unwrap();
  let release = releases.first().expect("No verified official stable package is available.");
  let started = Instant::now();
  let downloaded = adb_installer::download(&root.path, release).unwrap();
  let download_ms = started.elapsed().as_secs_f64() * 1000.0;
  let executable = downloaded["adb_path"].as_str().unwrap();
  assert_eq!(adb_installer::verify_selected(&root.path, executable).unwrap(), release.version);
  let version_root = root.path.join("adb").join(&release.version);
  let original = files(&version_root);
  assert!(original.len() > 4, "Acceptance must cover the complete SDK, not the earlier four-file runtime subset.");
  assert!(original.keys().any(|path| path.file_name().is_some_and(|name| name == "source.properties")));
  let uncompressed: u64 = original.values().map(|(size, _)| size).sum();
  let sentinel = root.path.join("separate-selected-tool");
  fs::write(&sentinel, b"disposable selection fixture, never executed").unwrap();
  let mut trials = Vec::new();
  for trial in 1..=3 {
    let started = Instant::now();
    let compacted = adb_installer::compact_inactive(&root.path, &[sentinel.to_string_lossy().to_string()]).unwrap();
    let compact_ms = started.elapsed().as_secs_f64() * 1000.0;
    let result = compacted["results"].as_array().unwrap().iter().find(|item| item["version"] == release.version).unwrap();
    let compressed = result["compressed"].as_bool().unwrap();
    let mut compressed_bytes = None;
    let mut restore_ms = None;
    if compressed {
      assert!(!version_root.exists());
      let retained = files(&root.path.join("adb/.retained").join(&release.version));
      let size: u64 = retained.values().map(|(size, _)| size).sum();
      assert!((1.0 - size as f64 / uncompressed as f64) >= 0.30);
      assert!(result["restore_ms"].as_f64().unwrap() <= 2000.0);
      compressed_bytes = Some(size);
      let listed = adb_installer::installed(&root.path).unwrap();
      assert_eq!(listed.len(), 1); assert!(listed[0].compressed && listed[0].adb_path.is_empty());
      let started = Instant::now();
      let restored = adb_installer::restore(&root.path, &release.version).unwrap();
      restore_ms = Some(started.elapsed().as_secs_f64() * 1000.0);
      assert_eq!(restored["adb_path"], downloaded["adb_path"]); assert_eq!(restored["restored"], true);
    } else {
      assert!(["insufficient_savings", "restore_too_slow"].contains(&result["reason"].as_str().unwrap()), "Unexpected compression failure: {}", result);
    }
    assert_eq!(files(&version_root), original, "Every SDK file and its receipt must survive byte-identically.");
    assert_eq!(adb_installer::verify_selected(&root.path, executable).unwrap(), release.version);
    let listed = adb_installer::installed(&root.path).unwrap();
    assert_eq!(listed.len(), 1); assert!(!listed[0].compressed);
    trials.push(json!({ "trial": trial, "compressed": compressed, "retained_bytes_including_manifest": compressed_bytes,
      "compact_and_verify_ms": compact_ms, "explicit_restore_and_version_verify_ms": restore_ms, "result": result }));
  }
  let disposable = root.path.clone();
  drop(root);
  assert!(!disposable.exists(), "The disposable SDK acceptance directory was not cleaned up.");
  let result = json!({ "source": "complete official Google Platform-Tools SDK", "version": release.version,
    "official_url": release.url, "published_checksum_type": release.checksum_type, "published_checksum": release.checksum,
    "download_archive_bytes": release.size, "download_stage_and_version_verify_ms": download_ms,
    "original_files_including_receipt": original.len(), "uncompressed_bytes_including_receipt": uncompressed, "trials": trials,
    "all_files_verified_equal": true, "temporary_cleanup_verified": true, "selected_tools_changed": false,
    "adb_server_started_or_stopped": false, "phone_used": false, "executables_run": "downloaded adb --version only" });
  fs::write(&report, serde_json::to_vec_pretty(&result).unwrap()).unwrap();
  println!("{}", result);
}
