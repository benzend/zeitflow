//! Decrypt node-config secrets the same way `lib/encryption.ts` does.
//!
//! Native connectors receive the parsed DB config. The Next.js callback
//! reloads the node and calls `decryptConfigSecrets`; the native path has to
//! do that itself or `authValue` would be sent as `enc:v1:...`.

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64;
use serde_json::{Map, Value};

const PREFIX: &str = "enc:v1:";
const SECRET_CONFIG_KEYS: &[&str] = &[
    "apiKey",
    "apiToken",
    "botToken",
    "token",
    "accessToken",
    "secretKey",
    "authToken",
    "authValue",
    "twilioAuthToken",
    "smtpPass",
    "resendApiKey",
    "webhookUrl",
];

pub fn decrypt_config_secrets(config: &Value) -> Result<Value, String> {
    decrypt_config_secrets_with_key(config, encryption_key_from_env()?.as_ref())
}

pub fn decrypt_config_secrets_with_key(
    config: &Value,
    key: Option<&[u8; 32]>,
) -> Result<Value, String> {
    match config {
        Value::Object(map) => {
            let mut out = Map::new();
            for (name, value) in map {
                if SECRET_CONFIG_KEYS.contains(&name.as_str())
                    && let Value::String(text) = value
                {
                    out.insert(name.clone(), Value::String(decrypt_value(text, key)?));
                    continue;
                }
                out.insert(name.clone(), decrypt_config_secrets_with_key(value, key)?);
            }
            Ok(Value::Object(out))
        }
        other => Ok(other.clone()),
    }
}

fn decrypt_value(value: &str, key: Option<&[u8; 32]>) -> Result<String, String> {
    if !value.starts_with(PREFIX) {
        return Ok(value.to_string());
    }
    let Some(key) = key else {
        return Err(
            "ENCRYPTION_KEY is required to decrypt encrypted node config secrets".to_string(),
        );
    };
    decrypt_prefixed(value, key)
}

fn decrypt_prefixed(encrypted: &str, key: &[u8; 32]) -> Result<String, String> {
    let payload = encrypted
        .strip_prefix(PREFIX)
        .ok_or_else(|| "Invalid encrypted value format".to_string())?;
    let parts: Vec<&str> = payload.split(':').collect();
    if parts.len() != 3 {
        return Err("Invalid encrypted value format".to_string());
    }
    let iv = BASE64
        .decode(parts[0])
        .map_err(|_| "Invalid encrypted value format".to_string())?;
    let auth_tag = BASE64
        .decode(parts[1])
        .map_err(|_| "Invalid encrypted value format".to_string())?;
    let ciphertext = BASE64
        .decode(parts[2])
        .map_err(|_| "Invalid encrypted value format".to_string())?;
    if iv.len() != 12 || auth_tag.len() != 16 {
        return Err("Invalid encrypted value format".to_string());
    }

    let cipher = Aes256Gcm::new_from_slice(key).map_err(|err| err.to_string())?;
    let nonce = Nonce::from_slice(&iv);
    let mut combined = ciphertext;
    combined.extend_from_slice(&auth_tag);
    let plaintext = cipher
        .decrypt(nonce, combined.as_ref())
        .map_err(|_| "Failed to decrypt node config secret".to_string())?;
    String::from_utf8(plaintext).map_err(|_| "Decrypted secret is not valid UTF-8".to_string())
}

fn encryption_key_from_env() -> Result<Option<[u8; 32]>, String> {
    match std::env::var("ENCRYPTION_KEY") {
        Ok(hex) if !hex.is_empty() => parse_encryption_key(&hex).map(Some),
        _ => Ok(None),
    }
}

pub fn parse_encryption_key(hex: &str) -> Result<[u8; 32], String> {
    if hex.len() != 64 {
        return Err("ENCRYPTION_KEY must be a 64-character hex string (32 bytes)".to_string());
    }
    let mut key = [0u8; 32];
    for (index, chunk) in hex.as_bytes().chunks(2).enumerate() {
        let text = std::str::from_utf8(chunk).map_err(|_| "ENCRYPTION_KEY is not valid hex")?;
        key[index] = u8::from_str_radix(text, 16)
            .map_err(|_| "ENCRYPTION_KEY is not valid hex".to_string())?;
    }
    Ok(key)
}

/// Collect decrypted secret fields for [`zf_connector_api::ExecutionContext`].
pub fn collect_secrets(config: &Value) -> std::collections::BTreeMap<String, String> {
    let mut secrets = std::collections::BTreeMap::new();
    collect_secrets_into(config, &mut secrets);
    secrets
}

fn collect_secrets_into(config: &Value, secrets: &mut std::collections::BTreeMap<String, String>) {
    let Value::Object(map) = config else {
        return;
    };
    for (name, value) in map {
        if SECRET_CONFIG_KEYS.contains(&name.as_str())
            && let Value::String(text) = value
        {
            secrets.insert(name.clone(), text.clone());
        } else {
            collect_secrets_into(value, secrets);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn encrypt_for_test(plaintext: &str, key: &[u8; 32]) -> String {
        let cipher = Aes256Gcm::new_from_slice(key).expect("key");
        let iv = [7u8; 12];
        let nonce = Nonce::from_slice(&iv);
        let combined = cipher
            .encrypt(nonce, plaintext.as_bytes())
            .expect("encrypt");
        let (ciphertext, tag) = combined.split_at(combined.len() - 16);
        format!(
            "{PREFIX}{}:{}:{}",
            BASE64.encode(iv),
            BASE64.encode(tag),
            BASE64.encode(ciphertext)
        )
    }

    #[test]
    fn plaintext_secrets_pass_through() {
        let config = json!({
            "httpRequestConfig": { "authValue": "plain-token", "url": "https://example.test" }
        });
        let decrypted = decrypt_config_secrets_with_key(&config, None).expect("decrypt");
        assert_eq!(
            decrypted["httpRequestConfig"]["authValue"],
            json!("plain-token")
        );
    }

    #[test]
    fn decrypts_nested_auth_value() {
        let key = parse_encryption_key(&"11".repeat(32)).expect("key");
        let encrypted = encrypt_for_test("secret-token", &key);
        let config = json!({
            "httpRequestConfig": { "authValue": encrypted, "url": "https://example.test" }
        });
        let decrypted = decrypt_config_secrets_with_key(&config, Some(&key)).expect("decrypt");
        assert_eq!(
            decrypted["httpRequestConfig"]["authValue"],
            json!("secret-token")
        );
        assert_eq!(
            decrypted["httpRequestConfig"]["url"],
            json!("https://example.test")
        );
    }

    #[test]
    fn decrypts_ciphertext_produced_by_node() {
        // Produced by lib/encryption.ts with ENCRYPTION_KEY = "ab" repeated 32 times.
        let key = parse_encryption_key(&"ab".repeat(32)).expect("key");
        let config = json!({
            "authValue": "enc:v1:mrZkL0o/OutX6LQw:c5fRSYMaxWaTSPDjVGq7Kw==:9oXJzkahg82/LzN4"
        });
        let decrypted = decrypt_config_secrets_with_key(&config, Some(&key)).expect("decrypt");
        assert_eq!(decrypted["authValue"], json!("secret-token"));
    }

    #[test]
    fn encrypted_value_without_key_fails_clearly() {
        let key = parse_encryption_key(&"22".repeat(32)).expect("key");
        let encrypted = encrypt_for_test("secret-token", &key);
        let config = json!({ "authValue": encrypted });
        let error = decrypt_config_secrets_with_key(&config, None).expect_err("missing key");
        assert!(error.contains("ENCRYPTION_KEY"));
    }
}
