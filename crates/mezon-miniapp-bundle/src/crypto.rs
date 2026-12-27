use std::collections::{BTreeMap, HashMap};
use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use rand::rngs::OsRng;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum CryptoError {
    #[error("{0}")]
    Error(String),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Ed25519KeyPairHex {
    #[serde(rename = "keyIdHex")]
    pub key_id_hex: String,
    #[serde(rename = "publicKeyHex")]
    pub public_key_hex: String,
    #[serde(rename = "privateKeyHex")]
    pub private_key_hex: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IntermediateRegistryKey {
    pub key_id_hex: String,
    pub public_key_hex: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IntermediateKeyManifestBody {
    pub version: u64,
    pub issued_at: u64,
    pub expires_at: u64,
    pub keys: Vec<IntermediateRegistryKey>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SignedIntermediateKeyManifest {
    pub body: IntermediateKeyManifestBody,
    pub root_signature_hex: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RevocationEntry {
    pub app_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_revoked_version_code: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exact_version_code: Option<u64>,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RevocationListBody {
    pub version: u64,
    pub issued_at: u64,
    pub entries: Vec<RevocationEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SignedRevocationList {
    pub body: RevocationListBody,
    pub signer_key_id_hex: String,
    pub signature_hex: String,
}

pub fn sha256_bytes(data: &[u8]) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(data);
    h.finalize().into()
}

pub fn key_id_from_public_hex(public_hex: &str) -> Result<[u8; 16], CryptoError> {
    let pub_bytes = hex::decode(public_hex).map_err(|e| CryptoError::Error(e.to_string()))?;
    if pub_bytes.len() != 32 {
        return Err(CryptoError::Error("Public key must be 32 bytes".into()));
    }
    let digest = sha256_bytes(&pub_bytes);
    let mut out = [0u8; 16];
    out.copy_from_slice(&digest[..16]);
    Ok(out)
}

pub fn generate_keypair() -> Ed25519KeyPairHex {
    let mut seed = [0u8; 32];
    OsRng.fill_bytes(&mut seed);
    let sk = SigningKey::from_bytes(&seed);
    let vk = sk.verifying_key();
    let pub_hex = hex::encode(vk.to_bytes());
    let key_id = key_id_from_public_hex(&pub_hex).unwrap();
    Ed25519KeyPairHex {
        key_id_hex: hex::encode(key_id),
        public_key_hex: pub_hex,
        private_key_hex: hex::encode(seed),
    }
}

pub fn sign_ed25519(message: &[u8], private_hex: &str) -> Result<[u8; 64], CryptoError> {
    let priv_bytes = hex::decode(private_hex).map_err(|e| CryptoError::Error(e.to_string()))?;
    let seed: [u8; 32] = priv_bytes
        .try_into()
        .map_err(|_| CryptoError::Error("Private seed must be 32 bytes".into()))?;
    let sk = SigningKey::from_bytes(&seed);
    Ok(sk.sign(message).to_bytes())
}

pub fn verify_ed25519(message: &[u8], signature: &[u8], public_hex: &str) -> bool {
    let Ok(pub_bytes) = hex::decode(public_hex) else { return false };
    let Ok(pub_arr): Result<[u8; 32], _> = pub_bytes.try_into() else { return false };
    let Ok(sig_arr): Result<[u8; 64], _> = signature.try_into() else { return false };
    let Ok(vk) = VerifyingKey::from_bytes(&pub_arr) else { return false };
    let sig = Signature::from_bytes(&sig_arr);
    vk.verify(message, &sig).is_ok()
}

fn sort_json(v: Value) -> Value {
    match v {
        Value::Object(map) => {
            let mut sorted = BTreeMap::new();
            for (k, val) in map {
                sorted.insert(k, sort_json(val));
            }
            let mut out = serde_json::Map::new();
            for (k, val) in sorted {
                out.insert(k, val);
            }
            Value::Object(out)
        }
        Value::Array(arr) => Value::Array(arr.into_iter().map(sort_json).collect()),
        other => other,
    }
}

pub fn canonical_json_bytes<T: Serialize>(obj: &T) -> Result<Vec<u8>, CryptoError> {
    let v = serde_json::to_value(obj).map_err(|e| CryptoError::Error(e.to_string()))?;
    serde_json::to_vec(&sort_json(v)).map_err(|e| CryptoError::Error(e.to_string()))
}

pub fn verify_intermediate_key_manifest(
    manifest: &SignedIntermediateKeyManifest,
    pinned_root_pub_hex: &str,
    now_unix_sec: u64,
) -> Result<HashMap<String, String>, CryptoError> {
    let sig = hex::decode(&manifest.root_signature_hex)
        .map_err(|e| CryptoError::Error(e.to_string()))?;
    let body_bytes = canonical_json_bytes(&manifest.body)?;
    if !verify_ed25519(&body_bytes, &sig, pinned_root_pub_hex) {
        return Err(CryptoError::Error("Invalid root signature on key manifest".into()));
    }
    if now_unix_sec > manifest.body.expires_at {
        return Err(CryptoError::Error("Intermediate key manifest expired".into()));
    }
    let mut map = HashMap::new();
    for k in &manifest.body.keys {
        let derived = hex::encode(key_id_from_public_hex(&k.public_key_hex)?);
        if derived != k.key_id_hex {
            return Err(CryptoError::Error(format!("Key ID mismatch: {}", k.key_id_hex)));
        }
        map.insert(k.key_id_hex.clone(), k.public_key_hex.clone());
    }
    Ok(map)
}

pub fn verify_revocation_list(
    list: &SignedRevocationList,
    trusted_registry_keys: &HashMap<String, String>,
) -> Result<Vec<RevocationEntry>, CryptoError> {
    let pub_hex = trusted_registry_keys
        .get(&list.signer_key_id_hex)
        .ok_or_else(|| CryptoError::Error("Untrusted revocation list signer".into()))?;
    let sig = hex::decode(&list.signature_hex).map_err(|e| CryptoError::Error(e.to_string()))?;
    let body_bytes = canonical_json_bytes(&list.body)?;
    if !verify_ed25519(&body_bytes, &sig, pub_hex) {
        return Err(CryptoError::Error("Invalid revocation list signature".into()));
    }
    Ok(list.body.entries.clone())
}

pub fn find_revocation_reason(
    entries: &[RevocationEntry],
    app_id: &str,
    version_code: u64,
) -> Option<String> {
    for e in entries {
        if e.app_id != app_id {
            continue;
        }
        if e.exact_version_code == Some(version_code) {
            return Some(e.reason.clone());
        }
        if let Some(max_v) = e.max_revoked_version_code {
            if version_code <= max_v {
                return Some(e.reason.clone());
            }
        }
    }
    None
}
