use std::collections::HashMap;
use std::sync::Mutex;
use aes_gcm::aead::Aead;
use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
use rand::rngs::OsRng;
use rand::RngCore;
use rusqlite::{params, Connection, OptionalExtension};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum KvError {
    #[error("KV error: {0}")]
    Error(String),
    #[error("KV quota exceeded: {used} > {quota}")]
    QuotaExceeded { used: usize, quota: usize },
}

/// Platform keyring / Keychain / Android Keystore abstraction storing ONLY the 32-byte wrapping DEK.
pub trait KeyringProvider: Send + Sync {
    fn get_or_create_dek(&self, app_id: &str, user_id: &str) -> Result<[u8; 32], KvError>;
}

#[derive(Default)]
pub struct InMemoryKeyring {
    keys: Mutex<HashMap<(String, String), [u8; 32]>>,
}

impl KeyringProvider for InMemoryKeyring {
    fn get_or_create_dek(&self, app_id: &str, user_id: &str) -> Result<[u8; 32], KvError> {
        let mut guard = self.keys.lock().map_err(|e| KvError::Error(e.to_string()))?;
        let k = (app_id.to_owned(), user_id.to_owned());
        if let Some(dek) = guard.get(&k) {
            return Ok(*dek);
        }
        let mut dek = [0u8; 32];
        OsRng.fill_bytes(&mut dek);
        guard.insert(k, dek);
        Ok(dek)
    }
}

pub struct EncryptedKvStore {
    conn: Mutex<Connection>,
    cipher: Aes256Gcm,
    pub quota_bytes: usize,
}

impl EncryptedKvStore {
    pub fn open_in_memory(
        keyring: &dyn KeyringProvider,
        app_id: &str,
        user_id: &str,
        quota_bytes: usize,
    ) -> Result<Self, KvError> {
        let conn = Connection::open_in_memory().map_err(|e| KvError::Error(e.to_string()))?;
        Self::init_with_conn(conn, keyring, app_id, user_id, quota_bytes)
    }

    pub fn open_file(
        db_path: &str,
        keyring: &dyn KeyringProvider,
        app_id: &str,
        user_id: &str,
        quota_bytes: usize,
    ) -> Result<Self, KvError> {
        let conn = Connection::open(db_path).map_err(|e| KvError::Error(e.to_string()))?;
        Self::init_with_conn(conn, keyring, app_id, user_id, quota_bytes)
    }

    fn init_with_conn(
        conn: Connection,
        keyring: &dyn KeyringProvider,
        app_id: &str,
        user_id: &str,
        quota_bytes: usize,
    ) -> Result<Self, KvError> {
        conn.execute(
            "CREATE TABLE IF NOT EXISTS kv_entries (k TEXT PRIMARY KEY, v BLOB NOT NULL)",
            [],
        )
        .map_err(|e| KvError::Error(e.to_string()))?;

        let dek = keyring.get_or_create_dek(app_id, user_id)?;
        let cipher = Aes256Gcm::new_from_slice(&dek).map_err(|e| KvError::Error(e.to_string()))?;
        Ok(Self {
            conn: Mutex::new(conn),
            cipher,
            quota_bytes,
        })
    }

    fn encrypt(&self, plaintext: &str) -> Result<Vec<u8>, KvError> {
        let mut nonce_bytes = [0u8; 12];
        OsRng.fill_bytes(&mut nonce_bytes);
        let nonce = Nonce::from_slice(&nonce_bytes);
        let ct = self
            .cipher
            .encrypt(nonce, plaintext.as_bytes())
            .map_err(|e| KvError::Error(e.to_string()))?;
        let mut out = Vec::with_capacity(12 + ct.len());
        out.extend_from_slice(&nonce_bytes);
        out.extend_from_slice(&ct);
        Ok(out)
    }

    fn decrypt(&self, blob: &[u8]) -> Result<String, KvError> {
        if blob.len() < 12 {
            return Err(KvError::Error("Corrupt encrypted KV blob".into()));
        }
        let nonce = Nonce::from_slice(&blob[..12]);
        let pt = self
            .cipher
            .decrypt(nonce, &blob[12..])
            .map_err(|e| KvError::Error(e.to_string()))?;
        String::from_utf8(pt).map_err(|e| KvError::Error(e.to_string()))
    }

    pub fn usage_bytes(&self) -> Result<usize, KvError> {
        let conn = self.conn.lock().map_err(|e| KvError::Error(e.to_string()))?;
        let total: i64 = conn
            .query_row("SELECT COALESCE(SUM(LENGTH(v)), 0) FROM kv_entries", [], |r| r.get(0))
            .map_err(|e| KvError::Error(e.to_string()))?;
        Ok(total.max(0) as usize)
    }

    pub fn get(&self, key: &str) -> Result<Option<String>, KvError> {
        let conn = self.conn.lock().map_err(|e| KvError::Error(e.to_string()))?;
        let blob: Option<Vec<u8>> = conn
            .query_row("SELECT v FROM kv_entries WHERE k = ?1", params![key], |r| r.get(0))
            .optional()
            .map_err(|e| KvError::Error(e.to_string()))?;
        match blob {
            Some(b) => Ok(Some(self.decrypt(&b)?)),
            None => Ok(None),
        }
    }

    pub fn set(&self, key: &str, value: &str) -> Result<(), KvError> {
        let blob = self.encrypt(value)?;
        let conn = self.conn.lock().map_err(|e| KvError::Error(e.to_string()))?;
        let total: i64 = conn
            .query_row("SELECT COALESCE(SUM(LENGTH(v)), 0) FROM kv_entries", [], |r| r.get(0))
            .map_err(|e| KvError::Error(e.to_string()))?;
        let prev_len: i64 = conn
            .query_row("SELECT COALESCE(LENGTH(v), 0) FROM kv_entries WHERE k = ?1", params![key], |r| r.get(0))
            .optional()
            .map_err(|e| KvError::Error(e.to_string()))?
            .unwrap_or(0);
        let next_total = (total - prev_len).max(0) as usize + blob.len();
        if next_total > self.quota_bytes {
            return Err(KvError::QuotaExceeded {
                used: next_total,
                quota: self.quota_bytes,
            });
        }
        conn.execute(
            "INSERT OR REPLACE INTO kv_entries (k, v) VALUES (?1, ?2)",
            params![key, blob],
        )
        .map_err(|e| KvError::Error(e.to_string()))?;
        Ok(())
    }

    pub fn delete(&self, key: &str) -> Result<(), KvError> {
        let conn = self.conn.lock().map_err(|e| KvError::Error(e.to_string()))?;
        conn.execute("DELETE FROM kv_entries WHERE k = ?1", params![key])
            .map_err(|e| KvError::Error(e.to_string()))?;
        Ok(())
    }

    pub fn list_keys(&self, prefix: Option<&str>) -> Result<Vec<String>, KvError> {
        let conn = self.conn.lock().map_err(|e| KvError::Error(e.to_string()))?;
        let mut stmt = conn
            .prepare("SELECT k FROM kv_entries ORDER BY k")
            .map_err(|e| KvError::Error(e.to_string()))?;
        let rows = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(|e| KvError::Error(e.to_string()))?;
        let mut out = Vec::new();
        for row in rows {
            let k = row.map_err(|e| KvError::Error(e.to_string()))?;
            if prefix.map_or(true, |p| k.starts_with(p)) {
                out.push(k);
            }
        }
        Ok(out)
    }
}
