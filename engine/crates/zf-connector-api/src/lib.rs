//! Connector contract used by `zf-engine`.
//!
//! A connector knows its id, a JSON config schema, the outputs it publishes,
//! and how to run one step. Secrets are passed in on the context. There are
//! no UI types here.

#![forbid(unsafe_code)]

use std::collections::BTreeMap;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use thiserror::Error;

/// Whether a failed or interrupted call may already have reached an external
/// provider. The engine never auto-retries [`SideEffectClass::External`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SideEffectClass {
    /// Pure logic. Safe to retry.
    None,
    /// The call may have sent email, Slack, SMS, or another provider request.
    External,
}

/// One output field a connector publishes for downstream nodes.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OutputField {
    pub name: String,
    pub description: String,
}

/// Values available to a single step.
#[derive(Debug, Clone)]
pub struct ExecutionContext {
    pub execution_id: i32,
    pub workflow_id: i32,
    pub user_id: String,
    pub node_id: String,
    pub node_type: String,
    pub node_label: String,
    pub entry_type: Option<String>,
    pub input_data: Value,
    pub variables: Map<String, Value>,
    /// Decrypted secrets keyed by config field name. Empty when the caller
    /// leaves decryption to the Next.js callback.
    pub secrets: BTreeMap<String, String>,
    pub idempotency_key: String,
}

/// Successful connector payload. `data` is stored as the step output and
/// later shaped by `collect_available_variables`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConnectorOutput {
    pub success: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default)]
    pub data: Value,
    /// When true the engine pauses the execution for human review.
    #[serde(default)]
    pub pause_for_review: bool,
}

impl ConnectorOutput {
    pub fn ok(data: Value) -> Self {
        Self {
            success: true,
            error: None,
            data,
            pause_for_review: false,
        }
    }

    pub fn fail(error: impl Into<String>) -> Self {
        Self {
            success: false,
            error: Some(error.into()),
            data: Value::Object(Map::new()),
            pause_for_review: false,
        }
    }

    pub fn pause() -> Self {
        Self {
            success: true,
            error: None,
            data: Value::Object(Map::new()),
            pause_for_review: true,
        }
    }
}

#[derive(Debug, Error)]
pub enum ConnectorError {
    #[error("{0}")]
    Failed(String),
    /// The request may already have reached the provider. Do not retry.
    #[error("uncertain delivery: {0}")]
    UncertainDelivery(String),
}

#[async_trait]
pub trait Connector: Send + Sync {
    fn id(&self) -> &str;
    fn config_schema(&self) -> Value;
    fn outputs(&self) -> Vec<OutputField>;
    fn side_effects(&self) -> SideEffectClass;
    async fn execute(
        &self,
        ctx: &ExecutionContext,
        cfg: Value,
    ) -> Result<ConnectorOutput, ConnectorError>;
}
