use anyhow::{bail, Context, Result};
use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Ed25519KeyPairHex {
    #[serde(rename = "keyIdHex")]
    pub key_id_hex: String,
    #[serde(rename = "publicKeyHex")]
    pub public_key_hex: String,
    #[serde(rename = "privateKeyHex")]
    pub private_key_hex: String,
}

pub fn sha256_bytes(data: &[u8]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(data);
    hasher.finalize().into()
}

pub fn sha256_hex(data: &[u8]) -> String {
    hex::encode(sha256_bytes(data))
}

pub fn key_id_from_public_key_hex(public_key_hex: &str) -> Result<[u8; 16]> {
    let pub_bytes = hex::decode(public_key_hex.trim())
        .with_context(|| "Invalid hex encoding for Ed25519 public key")?;
    if pub_bytes.len() != 32 {
        bail!(
            "Ed25519 public key must be 32 bytes, got {}",
            pub_bytes.len()
        );
    }
    let digest = sha256_bytes(&pub_bytes);
    let mut key_id = [0u8; 16];
    key_id.copy_from_slice(&digest[..16]);
    Ok(key_id)
}

pub fn generate_ed25519_keypair() -> Result<Ed25519KeyPairHex> {
    let mut seed = [0u8; 32];
    getrandom::getrandom(&mut seed)
        .map_err(|e| anyhow::anyhow!("Failed to generate OS entropy: {e}"))?;
    let signing = SigningKey::from_bytes(&seed);
    let verifying = signing.verifying_key();
    let public_key_hex = hex::encode(verifying.to_bytes());
    let private_key_hex = hex::encode(seed);
    let key_id_hex = hex::encode(key_id_from_public_key_hex(&public_key_hex)?);
    Ok(Ed25519KeyPairHex {
        key_id_hex,
        public_key_hex,
        private_key_hex,
    })
}

pub fn sign_ed25519(message: &[u8], private_key_hex: &str) -> Result<[u8; 64]> {
    let raw_priv = hex::decode(private_key_hex.trim())
        .with_context(|| "Invalid hex encoding for Ed25519 private key")?;
    if raw_priv.len() != 32 {
        bail!(
            "Ed25519 private seed must be 32 bytes, got {}",
            raw_priv.len()
        );
    }
    let mut seed = [0u8; 32];
    seed.copy_from_slice(&raw_priv);
    let signing = SigningKey::from_bytes(&seed);
    Ok(signing.sign(message).to_bytes())
}

pub fn verify_ed25519(message: &[u8], signature: &[u8], public_key_hex: &str) -> bool {
    if signature.len() != 64 {
        return false;
    }
    let Ok(raw_pub) = hex::decode(public_key_hex.trim()) else {
        return false;
    };
    if raw_pub.len() != 32 {
        return false;
    }
    let mut pub_arr = [0u8; 32];
    pub_arr.copy_from_slice(&raw_pub);
    let Ok(verifying) = VerifyingKey::from_bytes(&pub_arr) else {
        return false;
    };
    let mut sig_arr = [0u8; 64];
    sig_arr.copy_from_slice(signature);
    let sig = Signature::from_bytes(&sig_arr);
    verifying.verify(message, &sig).is_ok()
}

pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}
