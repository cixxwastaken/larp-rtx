//! The device key: an Ed25519 seed kept in `hub-identity.json` beside
//! `playtime.json`, protected with DPAPI on Windows. The seed is zeroized
//! when dropped and never logged or printed.

use std::path::Path;

use anyhow::{Context, Result, bail};
use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use ed25519_dalek::{Signer, SigningKey};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

pub(crate) const FILE: &str = "hub-identity.json";
const VERSION: u64 = 1;
const SEED_LEN: usize = 32;

type Seed = Zeroizing<[u8; SEED_LEN]>;

/// What `load` found. Anything that cannot be read as a key is
/// `Unreadable` and left on disk: it means "not joined" with a way to
/// restore, never a silently made new account.
pub(crate) enum Loaded {
    Missing,
    Ready(Identity),
    Unreadable,
}

pub(crate) struct Identity {
    signing: SigningKey,
}

impl std::fmt::Debug for Identity {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Identity(..)")
    }
}

impl Identity {
    fn from_seed(seed: &Seed) -> Self {
        Self {
            signing: SigningKey::from_bytes(seed),
        }
    }

    /// The public key, unpadded base64url (43 characters).
    pub(crate) fn public_key_b64(&self) -> String {
        URL_SAFE_NO_PAD.encode(self.signing.verifying_key().as_bytes())
    }

    /// An Ed25519 signature of `msg`, unpadded base64url (86 characters).
    pub(crate) fn sign_b64(&self, msg: &[u8]) -> String {
        URL_SAFE_NO_PAD.encode(self.signing.sign(msg).to_bytes())
    }

    fn seed(&self) -> Seed {
        Zeroizing::new(self.signing.to_bytes())
    }
}

/// The file on disk. Windows keeps `protected`; Linux keeps `seed`.
#[derive(Serialize, Deserialize)]
struct Stored {
    version: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    protected: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    seed: Option<Zeroizing<String>>,
}

/// The unencrypted backup the player keeps themselves.
#[derive(Serialize, Deserialize)]
struct Backup {
    version: u64,
    key: Zeroizing<String>,
}

fn seed_from(bytes: Vec<u8>) -> Option<Seed> {
    let bytes = Zeroizing::new(bytes);
    let seed: [u8; SEED_LEN] = bytes.as_slice().try_into().ok()?;
    Some(Zeroizing::new(seed))
}

#[cfg(windows)]
mod seal {
    use super::*;
    use windows::Win32::Foundation::{HLOCAL, LocalFree};
    use windows::Win32::Security::Cryptography::{
        CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
    };
    use windows::core::PCWSTR;

    /// Frees a blob Windows allocated, wiping it first.
    fn release(blob: CRYPT_INTEGER_BLOB) {
        if blob.pbData.is_null() {
            return;
        }
        // SAFETY: the blob was allocated by the call that filled it, and
        // is `cbData` bytes long; LocalFree is its documented release.
        unsafe {
            std::ptr::write_bytes(blob.pbData, 0, blob.cbData as usize);
            let _ = LocalFree(Some(HLOCAL(blob.pbData.cast())));
        }
    }

    pub(super) fn protect(seed: &Seed) -> Result<Stored> {
        let input = CRYPT_INTEGER_BLOB {
            cbData: SEED_LEN as u32,
            pbData: seed.as_ptr().cast_mut(),
        };
        let mut output = CRYPT_INTEGER_BLOB::default();
        // SAFETY: `input` points at the live seed; `output` receives a
        // Windows allocation that is copied and then released.
        unsafe {
            CryptProtectData(
                &input,
                PCWSTR::null(),
                None,
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        }
        .context("Protecting the hub key with Windows")?;
        // SAFETY: Windows filled `output` with `cbData` readable bytes.
        let blob = unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) };
        let protected = STANDARD.encode(blob);
        release(output);
        Ok(Stored {
            version: VERSION,
            protected: Some(protected),
            seed: None,
        })
    }

    pub(super) fn unprotect(stored: &Stored) -> Option<Seed> {
        let blob = STANDARD.decode(stored.protected.as_deref()?).ok()?;
        let input = CRYPT_INTEGER_BLOB {
            cbData: u32::try_from(blob.len()).ok()?,
            pbData: blob.as_ptr().cast_mut(),
        };
        let mut output = CRYPT_INTEGER_BLOB::default();
        // SAFETY: `input` points at `blob`, which outlives the call.
        unsafe {
            CryptUnprotectData(
                &input,
                None,
                None,
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        }
        .ok()?;
        // SAFETY: Windows filled `output` with `cbData` readable bytes.
        let plain = unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) };
        let seed = seed_from(plain.to_vec());
        release(output);
        seed
    }
}

#[cfg(not(windows))]
mod seal {
    use super::*;

    pub(super) fn protect(seed: &Seed) -> Result<Stored> {
        Ok(Stored {
            version: VERSION,
            protected: None,
            seed: Some(Zeroizing::new(STANDARD.encode(seed.as_slice()))),
        })
    }

    pub(super) fn unprotect(stored: &Stored) -> Option<Seed> {
        seed_from(STANDARD.decode(stored.seed.as_ref()?.as_bytes()).ok()?)
    }
}

/// Writes the key file. Without `replace` the write never overwrites:
/// the staged file is renamed into place only if nothing is there, so
/// two racing `create` calls cannot replace each other's key.
fn write(base: &Path, seed: &Seed, replace: bool) -> Result<()> {
    let stored = seal::protect(seed)?;
    let bytes = Zeroizing::new(serde_json::to_vec_pretty(&stored)?);
    let path = base.join(FILE);
    if replace {
        // The staged file is created private (mode 0600 on Linux).
        return crate::settings::atomic_write(&path, &bytes);
    }
    let staged = crate::settings::stage_write(&path, &bytes)?;
    match staged.persist_noclobber(&path) {
        Ok(_) => Ok(()),
        Err(error) if error.error.kind() == std::io::ErrorKind::AlreadyExists => {
            bail!("A hub key already exists")
        }
        Err(error) => Err(error.error).context("Saving the hub key"),
    }
}

fn random_seed() -> Result<Seed> {
    let mut seed = Zeroizing::new([0u8; SEED_LEN]);
    getrandom::fill(seed.as_mut_slice())
        .map_err(|error| anyhow::anyhow!("no random source: {error}"))?;
    Ok(seed)
}

/// Makes a new key. It refuses when any file is already there, readable
/// or not, so a key is never replaced by accident.
pub(crate) fn create(base: &Path) -> Result<Identity> {
    if base.join(FILE).try_exists().unwrap_or(true) {
        bail!("A hub key already exists");
    }
    let seed = random_seed()?;
    write(base, &seed, false)?;
    Ok(Identity::from_seed(&seed))
}

pub(crate) fn load(base: &Path) -> Loaded {
    let bytes = match std::fs::read(base.join(FILE)) {
        Ok(bytes) => Zeroizing::new(bytes),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Loaded::Missing,
        Err(_) => return Loaded::Unreadable,
    };
    let seed = serde_json::from_slice::<Stored>(bytes.as_slice())
        .ok()
        .filter(|stored| stored.version == VERSION)
        .and_then(|stored| seal::unprotect(&stored));
    match seed {
        Some(seed) => Loaded::Ready(Identity::from_seed(&seed)),
        None => Loaded::Unreadable,
    }
}

/// Writes an unencrypted backup of the key to `to`.
pub(crate) fn export(base: &Path, to: &Path) -> Result<()> {
    let Loaded::Ready(identity) = load(base) else {
        bail!("There is no readable hub key to back up");
    };
    let backup = Backup {
        version: VERSION,
        key: Zeroizing::new(URL_SAFE_NO_PAD.encode(identity.seed().as_slice())),
    };
    let bytes = Zeroizing::new(serde_json::to_vec_pretty(&backup)?);
    crate::settings::atomic_write(to, &bytes)
}

/// The chosen file is not a hub key backup (the UI says so in the player's language).
#[derive(Debug)]
pub(crate) struct NotBackup;

impl std::fmt::Display for NotBackup {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("That is not a hub key backup")
    }
}

impl std::error::Error for NotBackup {}

/// Replaces the current key with the one in a backup.
pub(crate) fn import(base: &Path, from: &Path) -> Result<Identity> {
    let bytes = Zeroizing::new(std::fs::read(from).context("Reading the backup")?);
    let seed = serde_json::from_slice::<Backup>(&bytes)
        .ok()
        .filter(|backup| backup.version == VERSION)
        .and_then(|backup| URL_SAFE_NO_PAD.decode(backup.key.as_bytes()).ok())
        .and_then(seed_from)
        .ok_or(NotBackup)?;
    write(base, &seed, true)?;
    Ok(Identity::from_seed(&seed))
}

/// Moves a key file this PC can't read out of the way, to
/// `hub-identity.json.unreadable-<n>` (the first free n), instead of deleting
/// it: a read error that passes (an antivirus lock) loses nothing.
pub(crate) fn set_aside(base: &Path) -> Result<()> {
    let path = base.join(FILE);
    if !path.try_exists().unwrap_or(true) {
        return Ok(());
    }
    for n in 1..=1000 {
        let aside = base.join(format!("{FILE}.unreadable-{n}"));
        if aside.try_exists().unwrap_or(true) {
            continue;
        }
        return std::fs::rename(&path, &aside).context("Moving the unreadable hub key aside");
    }
    bail!("Too many unreadable hub keys set aside")
}

/// Deletes the key file. A missing file is fine.
pub(crate) fn forget(base: &Path) -> Result<()> {
    match std::fs::remove_file(base.join(FILE)) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error.into()),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use ed25519_dalek::{Signature, Verifier, VerifyingKey};

    use super::*;

    fn decode(text: &str) -> Vec<u8> {
        use base64::Engine;
        base64::engine::general_purpose::URL_SAFE_NO_PAD
            .decode(text)
            .unwrap()
    }

    fn ready(base: &Path) -> Identity {
        match load(base) {
            Loaded::Ready(identity) => identity,
            _ => panic!("expected a ready identity"),
        }
    }

    #[test]
    fn create_then_load_signs_verifiably() {
        let temp = tempfile::tempdir().unwrap();
        let made = create(temp.path()).unwrap();
        let loaded = ready(temp.path());
        assert_eq!(made.public_key_b64(), loaded.public_key_b64());
        let public = made.public_key_b64();
        assert_eq!(public.len(), 43);
        assert!(!public.contains(['=', '+', '/']));
        let message = b"larprtx-hub-signin\nchallenge";
        let signature = loaded.sign_b64(message);
        assert_eq!(signature.len(), 86);
        let key = VerifyingKey::from_bytes(&decode(&public).try_into().unwrap()).unwrap();
        let signature = Signature::from_bytes(&decode(&signature).try_into().unwrap());
        key.verify(message, &signature).unwrap();
        assert!(key.verify(b"another message", &signature).is_err());
    }

    #[test]
    fn racing_creates_make_exactly_one_key() {
        for _ in 0..20 {
            let temp = tempfile::tempdir().unwrap();
            let base = temp.path().to_path_buf();
            let gate = std::sync::Arc::new(std::sync::Barrier::new(8));
            let threads: Vec<_> = (0..8)
                .map(|_| {
                    let (base, gate) = (base.clone(), gate.clone());
                    std::thread::spawn(move || {
                        gate.wait();
                        create(&base).ok().map(|identity| identity.public_key_b64())
                    })
                })
                .collect();
            let made: Vec<String> = threads
                .into_iter()
                .filter_map(|t| t.join().unwrap())
                .collect();
            assert_eq!(made.len(), 1, "{made:?}");
            assert_eq!(ready(&base).public_key_b64(), made[0]);
        }
    }

    #[test]
    fn missing_file_is_missing() {
        let temp = tempfile::tempdir().unwrap();
        assert!(matches!(load(temp.path()), Loaded::Missing));
    }

    #[test]
    fn create_refuses_when_a_key_exists() {
        let temp = tempfile::tempdir().unwrap();
        let first = create(temp.path()).unwrap();
        assert!(create(temp.path()).is_err());
        assert_eq!(ready(temp.path()).public_key_b64(), first.public_key_b64());
    }

    #[test]
    fn unreadable_identity_is_not_joined_and_is_kept() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join(FILE);
        let bad_blob = r#"{"version":1,"protected":"AAAA","seed":"AAAA"}"#;
        for text in ["{not json", "", bad_blob, r#"{"version":2}"#] {
            std::fs::write(&path, text).unwrap();
            assert!(matches!(load(temp.path()), Loaded::Unreadable), "{text}");
            assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
        }
        // A key is never made over an unreadable file.
        std::fs::write(&path, bad_blob).unwrap();
        assert!(create(temp.path()).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), bad_blob);
    }

    #[test]
    fn export_then_import_on_another_base_gives_the_same_public_key() {
        let (one, two) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let made = create(one.path()).unwrap();
        let backup = one.path().join("backup.json");
        export(one.path(), &backup).unwrap();
        let text = std::fs::read_to_string(&backup).unwrap();
        let json: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(json["version"], 1);
        assert_eq!(decode(json["key"].as_str().unwrap()).len(), 32);
        let imported = import(two.path(), &backup).unwrap();
        assert_eq!(imported.public_key_b64(), made.public_key_b64());
        assert_eq!(ready(two.path()).public_key_b64(), made.public_key_b64());
    }

    #[test]
    fn import_replaces_the_current_key_and_refuses_a_bad_backup() {
        let (one, two) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let made = create(one.path()).unwrap();
        let backup = one.path().join("backup.json");
        export(one.path(), &backup).unwrap();
        let other = create(two.path()).unwrap();
        assert_ne!(other.public_key_b64(), made.public_key_b64());
        import(two.path(), &backup).unwrap();
        assert_eq!(ready(two.path()).public_key_b64(), made.public_key_b64());
        let junk = one.path().join("junk.json");
        std::fs::write(&junk, r#"{"version":1,"key":"short"}"#).unwrap();
        assert!(import(two.path(), &junk).is_err());
        assert_eq!(ready(two.path()).public_key_b64(), made.public_key_b64());
    }

    #[test]
    fn export_refuses_without_a_readable_key() {
        let temp = tempfile::tempdir().unwrap();
        let to = temp.path().join("backup.json");
        assert!(export(temp.path(), &to).is_err());
        assert!(!to.exists());
    }

    #[test]
    fn forget_removes_the_file() {
        let temp = tempfile::tempdir().unwrap();
        create(temp.path()).unwrap();
        forget(temp.path()).unwrap();
        assert!(!temp.path().join(FILE).exists());
        assert!(matches!(load(temp.path()), Loaded::Missing));
        forget(temp.path()).unwrap();
    }

    #[test]
    fn the_file_never_holds_the_plain_seed_on_windows() {
        let temp = tempfile::tempdir().unwrap();
        let made = create(temp.path()).unwrap();
        let text = std::fs::read_to_string(temp.path().join(FILE)).unwrap();
        let json: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(json["version"], 1);
        if cfg!(windows) {
            assert!(json.get("seed").is_none());
            assert!(json["protected"].is_string());
        } else {
            assert!(json["seed"].is_string());
        }
        assert!(!text.contains(&made.public_key_b64()));
    }

    #[cfg(unix)]
    #[test]
    fn the_file_is_private_on_linux() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        create(temp.path()).unwrap();
        let mode = std::fs::metadata(temp.path().join(FILE)).unwrap().permissions().mode();
        assert_eq!(mode & 0o077, 0);
    }

    #[test]
    fn debug_never_prints_key_material() {
        let temp = tempfile::tempdir().unwrap();
        let made = create(temp.path()).unwrap();
        assert!(!format!("{made:?}").contains(&made.public_key_b64()));
    }
}
