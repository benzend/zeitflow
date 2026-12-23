//! Forwards a step to `POST /api/internal/execute-node`.
//!
//! The request is signed with HMAC-SHA256 over `timestamp.body`. A timeout or
//! a dropped connection is reported as uncertain delivery so the engine will
//! not retry a call that may already have reached a provider.

#![forbid(unsafe_code)]

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use async_trait::async_trait;
use hmac::{Hmac, Mac};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::Sha256;
use zf_connector_api::{
    Connector, ConnectorError, ConnectorOutput, ExecutionContext, OutputField, SideEffectClass,
};

type HmacSha256 = Hmac<Sha256>;

#[derive(Clone)]
pub struct NodeCallbackConnector {
    client: Client,
    callback_url: String,
    secret: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CallbackRequest {
    execution_id: i32,
    node_id: String,
    node_type: String,
    config: Value,
    variables: Value,
    idempotency_key: String,
    user_id: String,
    input_data: Value,
    entry_type: Option<String>,
}

#[derive(Debug, Deserialize)]
struct CallbackResponse {
    success: bool,
    error: Option<String>,
    data: Option<Value>,
}

impl NodeCallbackConnector {
    pub fn new(callback_url: String, secret: String) -> Result<Self, ConnectorError> {
        let client = Client::builder()
            .timeout(Duration::from_secs(55))
            .build()
            .map_err(|err| ConnectorError::Failed(err.to_string()))?;
        Ok(Self {
            client,
            callback_url,
            secret,
        })
    }
}

#[async_trait]
impl Connector for NodeCallbackConnector {
    fn id(&self) -> &str {
        "node-callback"
    }

    fn config_schema(&self) -> Value {
        json!({ "type": "object" })
    }

    fn outputs(&self) -> Vec<OutputField> {
        Vec::new()
    }

    fn side_effects(&self) -> SideEffectClass {
        SideEffectClass::External
    }

    async fn execute(
        &self,
        ctx: &ExecutionContext,
        cfg: Value,
    ) -> Result<ConnectorOutput, ConnectorError> {
        let body = CallbackRequest {
            execution_id: ctx.execution_id,
            node_id: ctx.node_id.clone(),
            node_type: ctx.node_type.clone(),
            config: cfg,
            variables: Value::Object(ctx.variables.clone()),
            idempotency_key: ctx.idempotency_key.clone(),
            user_id: ctx.user_id.clone(),
            input_data: ctx.input_data.clone(),
            entry_type: ctx.entry_type.clone(),
        };
        let raw =
            serde_json::to_vec(&body).map_err(|err| ConnectorError::Failed(err.to_string()))?;
        let timestamp = unix_secs();
        let signature = sign(&self.secret, timestamp, &raw)?;

        let response = self
            .client
            .post(&self.callback_url)
            .header("content-type", "application/json")
            .header("x-zf-timestamp", timestamp.to_string())
            .header("x-zf-signature", signature)
            .header("x-zf-idempotency-key", &ctx.idempotency_key)
            .body(raw)
            .send()
            .await
            .map_err(|err| ConnectorError::UncertainDelivery(err.to_string()))?;

        let status = response.status();
        let bytes = response
            .bytes()
            .await
            .map_err(|err| ConnectorError::UncertainDelivery(err.to_string()))?;

        if !status.is_success() {
            // A completed HTTP error means the callback answered. 5xx after
            // the handler started is still treated as uncertain.
            if status.is_server_error() {
                return Err(ConnectorError::UncertainDelivery(format!(
                    "callback returned {status}"
                )));
            }
            return Err(ConnectorError::Failed(format!(
                "callback returned {status}: {}",
                String::from_utf8_lossy(&bytes)
            )));
        }

        let parsed: CallbackResponse = serde_json::from_slice(&bytes)
            .map_err(|err| ConnectorError::UncertainDelivery(err.to_string()))?;
        if parsed.success {
            Ok(ConnectorOutput::ok(parsed.data.unwrap_or(Value::Null)))
        } else {
            Ok(ConnectorOutput::fail(parsed.error.unwrap_or_else(|| {
                "callback reported failure".to_string()
            })))
        }
    }
}

pub fn sign(secret: &str, timestamp: u64, body: &[u8]) -> Result<String, ConnectorError> {
    let mut mac = HmacSha256::new_from_slice(secret.as_bytes())
        .map_err(|err| ConnectorError::Failed(err.to_string()))?;
    mac.update(timestamp.to_string().as_bytes());
    mac.update(b".");
    mac.update(body);
    Ok(hex::encode(mac.finalize().into_bytes()))
}

fn unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signature_is_stable() {
        let sig = sign("secret", 1_700_000_000, br#"{"a":1}"#).expect("sign");
        assert_eq!(sig.len(), 64);
        let again = sign("secret", 1_700_000_000, br#"{"a":1}"#).expect("sign");
        assert_eq!(sig, again);
        let other = sign("secret", 1_700_000_001, br#"{"a":1}"#).expect("sign");
        assert_ne!(sig, other);
    }
}
