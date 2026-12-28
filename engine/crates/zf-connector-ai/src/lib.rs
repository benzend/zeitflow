//! Native `ai` connector.
//!
//! Matches `pages/api/workflow/[id]/execute.ts` and `lib/execute-node-step.ts`:
//!
//! - config lives under `aiConfig` (`model`, `systemPrompt`, `userPrompt`)
//! - prompts use the execute.ts substituter (`zf_core::substitute_variables`)
//! - provider is OpenRouter, same as `lib/openrouter.ts`
//! - success output is `{ "response": "<text>" }`
//! - `outputType` / `outputStructure` are stored on the node but unused at runtime
//!
//! A missing `OPENROUTER_API_KEY` fails the step with a clear error instead of
//! crashing the worker at startup. Tests point `OPENROUTER_BASE_URL` at a local
//! mock; production uses `https://openrouter.ai/api/v1`.

#![forbid(unsafe_code)]

use std::time::Duration;

use async_trait::async_trait;
use reqwest::Client;
use serde::Deserialize;
use serde_json::{Value, json};
use tracing::{info, warn};
use zf_connector_api::{
    Connector, ConnectorError, ConnectorOutput, ExecutionContext, OutputField, SideEffectClass,
};
use zf_core::substitute_variables;

const DEFAULT_MODEL: &str = "google/gemini-2.0-flash-001";
const DEFAULT_BASE_URL: &str = "https://openrouter.ai/api/v1";
const DEFAULT_TIMEOUT_SECS: u64 = 300;

#[derive(Clone)]
pub struct AiConnector {
    client: Client,
    api_key: Option<String>,
    base_url: String,
}

#[derive(Debug, Deserialize)]
struct ChatResponse {
    choices: Option<Vec<Choice>>,
    error: Option<ProviderError>,
}

#[derive(Debug, Deserialize)]
struct Choice {
    message: Option<ChoiceMessage>,
}

#[derive(Debug, Deserialize)]
struct ChoiceMessage {
    content: Option<Value>,
}

#[derive(Debug, Deserialize)]
struct ProviderError {
    message: Option<String>,
}

impl AiConnector {
    pub fn from_env() -> Result<Self, ConnectorError> {
        let timeout_secs = std::env::var("ZF_AI_TIMEOUT_SECS")
            .ok()
            .and_then(|value| value.parse().ok())
            .unwrap_or(DEFAULT_TIMEOUT_SECS);
        let api_key = std::env::var("OPENROUTER_API_KEY")
            .ok()
            .filter(|value| !value.is_empty());
        let base_url = std::env::var("OPENROUTER_BASE_URL")
            .ok()
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| DEFAULT_BASE_URL.to_string());
        Self::new(api_key, base_url, Duration::from_secs(timeout_secs.max(1)))
    }

    pub fn new(
        api_key: Option<String>,
        base_url: String,
        timeout: Duration,
    ) -> Result<Self, ConnectorError> {
        let client = Client::builder()
            .timeout(timeout)
            .build()
            .map_err(|err| ConnectorError::Failed(err.to_string()))?;
        Ok(Self {
            client,
            api_key,
            base_url: base_url.trim_end_matches('/').to_string(),
        })
    }
}

#[async_trait]
impl Connector for AiConnector {
    fn id(&self) -> &str {
        "ai"
    }

    fn config_schema(&self) -> Value {
        json!({
            "type": "object",
            "properties": {
                "model": { "type": "string" },
                "systemPrompt": { "type": "string" },
                "userPrompt": { "type": "string" }
            }
        })
    }

    fn outputs(&self) -> Vec<OutputField> {
        vec![OutputField {
            name: "output".to_string(),
            description: "Model response text, exposed downstream as {{label.output}}".to_string(),
        }]
    }

    fn side_effects(&self) -> SideEffectClass {
        SideEffectClass::External
    }

    async fn execute(
        &self,
        ctx: &ExecutionContext,
        cfg: Value,
    ) -> Result<ConnectorOutput, ConnectorError> {
        let Some(api_key) = self.api_key.as_deref() else {
            return Ok(ConnectorOutput::fail("OPENROUTER_API_KEY is not set"));
        };

        let config = cfg.get("aiConfig").cloned().unwrap_or(cfg);
        let variables = Value::Object(ctx.variables.clone());
        let model = config
            .get("model")
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
            .unwrap_or(DEFAULT_MODEL);
        let system_prompt = config
            .get("systemPrompt")
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
            .map(|prompt| substitute_variables(prompt, &variables))
            .unwrap_or_default();
        let user_prompt = config
            .get("userPrompt")
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
            .map(|prompt| substitute_variables(prompt, &variables))
            .unwrap_or_default();

        info!(model, "starting AI request");

        let mut messages = Vec::new();
        if !system_prompt.is_empty() {
            messages.push(json!({ "role": "system", "content": system_prompt }));
        }
        messages.push(json!({ "role": "user", "content": user_prompt }));

        let url = format!("{}/chat/completions", self.base_url);
        let response = self
            .client
            .post(&url)
            .header("Authorization", format!("Bearer {api_key}"))
            .header("HTTP-Referer", "https://zeitflow.io")
            .header("X-Title", "ZeitFlow")
            .header("Content-Type", "application/json")
            .json(&json!({
                "model": model,
                "messages": messages,
            }))
            .send()
            .await;

        let response = match response {
            Ok(response) => response,
            Err(error) => {
                warn!(%error, "OpenRouter request failed");
                return Ok(ConnectorOutput::fail(format!("AI request failed: {error}")));
            }
        };

        let status = response.status();
        let bytes = match response.bytes().await {
            Ok(bytes) => bytes,
            Err(error) => {
                return Ok(ConnectorOutput::fail(format!("AI request failed: {error}")));
            }
        };

        let parsed: ChatResponse = match serde_json::from_slice(&bytes) {
            Ok(parsed) => parsed,
            Err(_) => {
                let snippet = String::from_utf8_lossy(&bytes);
                return Ok(ConnectorOutput::fail(format!(
                    "AI request failed: OpenRouter returned {status}: {snippet}"
                )));
            }
        };

        if !status.is_success() {
            let message = parsed
                .error
                .and_then(|error| error.message)
                .unwrap_or_else(|| format!("OpenRouter returned {status}"));
            return Ok(ConnectorOutput::fail(message));
        }

        if let Some(error) = parsed.error.and_then(|error| error.message) {
            return Ok(ConnectorOutput::fail(error));
        }

        let text = parsed
            .choices
            .as_ref()
            .and_then(|choices| choices.first())
            .and_then(|choice| choice.message.as_ref())
            .and_then(|message| message.content.as_ref())
            .map(content_to_text)
            .unwrap_or_default();

        Ok(ConnectorOutput::ok(json!({ "response": text })))
    }
}

fn content_to_text(content: &Value) -> String {
    match content {
        Value::String(text) => text.clone(),
        Value::Array(parts) => parts
            .iter()
            .filter_map(|part| {
                part.get("text")
                    .and_then(Value::as_str)
                    .or_else(|| part.as_str())
            })
            .collect::<Vec<_>>()
            .join(""),
        other => other.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;
    use zf_connector_api::ExecutionContext;

    fn ctx(variables: Value) -> ExecutionContext {
        ExecutionContext {
            execution_id: 1,
            workflow_id: 1,
            user_id: "user-1".to_string(),
            node_id: "ai-1".to_string(),
            node_type: "ai".to_string(),
            node_label: "Summarize".to_string(),
            entry_type: None,
            input_data: json!({}),
            variables: variables.as_object().cloned().unwrap_or_default(),
            secrets: Default::default(),
            idempotency_key: "1:ai-1:1".to_string(),
        }
    }

    async fn spawn_mock(
        status: u16,
        response_body: &'static str,
    ) -> (String, tokio::sync::oneshot::Receiver<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        let (tx, rx) = tokio::sync::oneshot::channel();
        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.expect("accept");
            let mut buf = vec![0u8; 16_384];
            let n = socket.read(&mut buf).await.expect("read");
            let raw = String::from_utf8_lossy(&buf[..n]).into_owned();
            let reason = if status == 200 { "OK" } else { "ERR" };
            let response = format!(
                "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{response_body}",
                response_body.len()
            );
            socket.write_all(response.as_bytes()).await.expect("write");
            let _ = tx.send(raw);
        });
        (format!("http://{addr}/api/v1"), rx)
    }

    #[tokio::test]
    async fn missing_api_key_fails_clearly() {
        let connector = AiConnector::new(
            None,
            "http://127.0.0.1:1/api/v1".to_string(),
            Duration::from_secs(2),
        )
        .expect("client");
        let output = connector
            .execute(
                &ctx(json!({})),
                json!({"aiConfig": { "userPrompt": "Hello" }}),
            )
            .await
            .expect("execute");
        assert!(!output.success);
        assert_eq!(
            output.error.as_deref(),
            Some("OPENROUTER_API_KEY is not set")
        );
    }

    #[tokio::test]
    async fn success_returns_response_and_substitutes_prompts() {
        let (base, rx) =
            spawn_mock(200, r#"{"choices":[{"message":{"content":"Hello Ada"}}]}"#).await;
        let connector =
            AiConnector::new(Some("test-key".to_string()), base, Duration::from_secs(5))
                .expect("client");
        let output = connector
            .execute(
                &ctx(json!({ "support_ticket": { "customer_name": "Ada" } })),
                json!({"aiConfig": {
                    "model": "google/gemini-2.0-flash-001",
                    "systemPrompt": "Be brief",
                    "userPrompt": "Hello {{support_ticket.customer_name}} {{missing}}"
                }}),
            )
            .await
            .expect("execute");
        assert!(output.success);
        assert_eq!(output.data, json!({ "response": "Hello Ada" }));

        let raw = rx.await.expect("captured");
        assert!(raw.contains("POST /api/v1/chat/completions"));
        assert!(
            raw.to_ascii_lowercase()
                .contains("authorization: bearer test-key")
        );
        assert!(raw.contains("Hello Ada "));
        assert!(raw.contains("Be brief"));
        assert!(raw.contains("google/gemini-2.0-flash-001"));
        // execute.ts substituter replaces missing placeholders with empty string.
        assert!(!raw.contains("{{missing}}"));
    }

    #[tokio::test]
    async fn default_model_is_gemini_flash() {
        let (base, rx) = spawn_mock(200, r#"{"choices":[{"message":{"content":"ok"}}]}"#).await;
        let connector =
            AiConnector::new(Some("test-key".to_string()), base, Duration::from_secs(5))
                .expect("client");
        connector
            .execute(&ctx(json!({})), json!({"aiConfig": { "userPrompt": "Hi" }}))
            .await
            .expect("execute");
        let raw = rx.await.expect("captured");
        assert!(raw.contains(DEFAULT_MODEL));
        assert!(!raw.contains("\"role\":\"system\""));
    }

    #[tokio::test]
    async fn provider_error_fails_the_step() {
        let (base, _rx) = spawn_mock(401, r#"{"error":{"message":"Invalid API key"}}"#).await;
        let connector = AiConnector::new(Some("bad-key".to_string()), base, Duration::from_secs(5))
            .expect("client");
        let output = connector
            .execute(&ctx(json!({})), json!({"aiConfig": { "userPrompt": "Hi" }}))
            .await
            .expect("execute");
        assert!(!output.success);
        assert_eq!(output.error.as_deref(), Some("Invalid API key"));
    }
}
