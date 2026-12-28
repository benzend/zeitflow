//! Native `http_request` connector.
//!
//! Behavior matches `lib/integrations/executors/http-request.ts` as invoked
//! from `lib/execute-node-step.ts`:
//!
//! - config lives under `httpRequestConfig`
//! - URL, body, headers, and authValue use the integration substituter
//! - methods GET/POST/PUT/PATCH/DELETE; body only on POST/PUT/PATCH when non-empty
//! - query parameters are part of the URL (Node has no separate query field)
//! - Node performs no SSRF allow/deny checks; this connector does not add any
//! - HTTP 4xx/5xx still succeed so later condition nodes can branch on status
//! - network failures fail the step
//!
//! Node `fetch` has no executor-level timeout. The worker uses
//! `ZF_HTTP_TIMEOUT_SECS` (default 300, matching undici's headers timeout).

#![forbid(unsafe_code)]

use std::collections::BTreeMap;
use std::time::Duration;

use async_trait::async_trait;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use reqwest::{Client, Method};
use serde_json::{Map, Value, json};
use tracing::{debug, info};
use zf_connector_api::{
    Connector, ConnectorError, ConnectorOutput, ExecutionContext, OutputField, SideEffectClass,
};
use zf_core::substitute_integration_variables;

const DEFAULT_TIMEOUT_SECS: u64 = 300;

#[derive(Clone)]
pub struct HttpRequestConnector {
    client: Client,
}

impl HttpRequestConnector {
    pub fn from_env() -> Result<Self, ConnectorError> {
        let timeout_secs = std::env::var("ZF_HTTP_TIMEOUT_SECS")
            .ok()
            .and_then(|value| value.parse().ok())
            .unwrap_or(DEFAULT_TIMEOUT_SECS);
        Self::new(Duration::from_secs(timeout_secs.max(1)))
    }

    pub fn new(timeout: Duration) -> Result<Self, ConnectorError> {
        let client = Client::builder()
            .timeout(timeout)
            .build()
            .map_err(|err| ConnectorError::Failed(err.to_string()))?;
        Ok(Self { client })
    }
}

#[async_trait]
impl Connector for HttpRequestConnector {
    fn id(&self) -> &str {
        "http_request"
    }

    fn config_schema(&self) -> Value {
        json!({
            "type": "object",
            "properties": {
                "url": { "type": "string" },
                "method": { "type": "string" },
                "headers": { "type": "string" },
                "body": { "type": "string" },
                "authType": { "type": "string" },
                "authValue": { "type": "string" }
            }
        })
    }

    fn outputs(&self) -> Vec<OutputField> {
        vec![
            OutputField {
                name: "statusCode".to_string(),
                description: "HTTP response status code".to_string(),
            },
            OutputField {
                name: "body".to_string(),
                description: "Response body as string".to_string(),
            },
            OutputField {
                name: "parsedBody".to_string(),
                description: "Parsed JSON response (if applicable)".to_string(),
            },
            OutputField {
                name: "status".to_string(),
                description: "Request status (success/error)".to_string(),
            },
        ]
    }

    fn side_effects(&self) -> SideEffectClass {
        SideEffectClass::External
    }

    async fn execute(
        &self,
        ctx: &ExecutionContext,
        cfg: Value,
    ) -> Result<ConnectorOutput, ConnectorError> {
        let config = cfg.get("httpRequestConfig").cloned().unwrap_or(cfg);
        let variables = Value::Object(ctx.variables.clone());

        let url = substitute_integration_variables(string_field(&config, "url"), &variables);
        let body = substitute_integration_variables(string_field(&config, "body"), &variables);
        let auth_value =
            substitute_integration_variables(string_field(&config, "authValue"), &variables);
        let headers_raw =
            substitute_integration_variables(string_field(&config, "headers"), &variables);
        let method = string_field(&config, "method");
        let method = if method.is_empty() { "GET" } else { method };
        let auth_type = string_field(&config, "authType");
        let auth_type = if auth_type.is_empty() {
            "none"
        } else {
            auth_type
        };

        info!(method, has_url = !url.is_empty(), "starting HTTP request");

        if url.is_empty() {
            return Ok(ConnectorOutput {
                success: false,
                error: Some("No URL specified".to_string()),
                data: json!({ "status": "failed", "error": "Missing URL" }),
                pause_for_review: false,
            });
        }

        let mut headers = BTreeMap::new();
        if !headers_raw.trim().is_empty() {
            match serde_json::from_str::<Value>(&headers_raw) {
                Ok(Value::Object(map)) => {
                    for (name, value) in map {
                        headers.insert(name, header_value_to_string(&value));
                    }
                }
                Ok(_) | Err(_) => {
                    return Ok(ConnectorOutput {
                        success: false,
                        error: Some(
                            "Invalid JSON in headers field. Headers must be a valid JSON object."
                                .to_string(),
                        ),
                        data: json!({ "status": "failed", "error": "Invalid header JSON" }),
                        pause_for_review: false,
                    });
                }
            }
        }

        if auth_type == "bearer" && !auth_value.is_empty() {
            headers.insert("Authorization".to_string(), format!("Bearer {auth_value}"));
        } else if auth_type == "basic" && !auth_value.is_empty() {
            headers.insert(
                "Authorization".to_string(),
                format!("Basic {}", base64_encode(auth_value.as_bytes())),
            );
        } else if auth_type == "api_key" && !auth_value.is_empty() {
            headers.insert("X-API-Key".to_string(), auth_value);
        }

        let method = match Method::from_bytes(method.as_bytes()) {
            Ok(method) => method,
            Err(_) => {
                return Ok(ConnectorOutput::fail(format!(
                    "HTTP request failed: invalid method {method}"
                )));
            }
        };

        let mut request = self.client.request(method.clone(), &url);
        match header_map(&headers) {
            Ok(map) => {
                request = request.headers(map);
            }
            Err(error) => {
                return Ok(ConnectorOutput {
                    success: false,
                    error: Some(format!("HTTP request failed: {error}")),
                    data: json!({ "status": "failed", "error": error }),
                    pause_for_review: false,
                });
            }
        }

        if matches!(method.as_str(), "POST" | "PUT" | "PATCH") && !body.is_empty() {
            request = request.body(body);
        }

        debug!(method = %method, "sending HTTP request");

        let response = match request.send().await {
            Ok(response) => response,
            Err(error) => {
                let message = error.to_string();
                return Ok(ConnectorOutput {
                    success: false,
                    error: Some(format!("HTTP request failed: {message}")),
                    data: json!({ "status": "failed", "error": message }),
                    pause_for_review: false,
                });
            }
        };

        let status = response.status();
        let response_body = match response.bytes().await {
            Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
            Err(error) => {
                let message = error.to_string();
                return Ok(ConnectorOutput {
                    success: false,
                    error: Some(format!("HTTP request failed: {message}")),
                    data: json!({ "status": "failed", "error": message }),
                    pause_for_review: false,
                });
            }
        };

        let parsed_body = serde_json::from_str::<Value>(&response_body).ok();
        let mut data = Map::new();
        data.insert("success".to_string(), Value::Bool(true));
        data.insert(
            "statusCode".to_string(),
            Value::Number(status.as_u16().into()),
        );
        data.insert("body".to_string(), Value::String(response_body));
        if let Some(parsed) = parsed_body {
            data.insert("parsedBody".to_string(), parsed);
        }
        data.insert(
            "status".to_string(),
            Value::String(if status.is_success() {
                "success".to_string()
            } else {
                "error".to_string()
            }),
        );

        Ok(ConnectorOutput::ok(Value::Object(data)))
    }
}

fn string_field<'a>(config: &'a Value, name: &str) -> &'a str {
    config.get(name).and_then(Value::as_str).unwrap_or("")
}

fn header_value_to_string(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Null => "null".to_string(),
        Value::Bool(flag) => flag.to_string(),
        Value::Number(number) => number.to_string(),
        other => other.to_string(),
    }
}

fn header_map(headers: &BTreeMap<String, String>) -> Result<HeaderMap, String> {
    let mut map = HeaderMap::new();
    for (name, value) in headers {
        let header_name = HeaderName::from_bytes(name.as_bytes())
            .map_err(|err| format!("invalid header name {name}: {err}"))?;
        let header_value = HeaderValue::from_str(value)
            .map_err(|err| format!("invalid header value for {name}: {err}"))?;
        map.insert(header_name, header_value);
    }
    Ok(map)
}

fn base64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    let mut index = 0;
    while index < bytes.len() {
        let b0 = bytes[index];
        let b1 = bytes.get(index + 1).copied();
        let b2 = bytes.get(index + 2).copied();
        out.push(TABLE[(b0 >> 2) as usize] as char);
        match (b1, b2) {
            (Some(b1), Some(b2)) => {
                out.push(TABLE[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
                out.push(TABLE[(((b1 & 0x0f) << 2) | (b2 >> 6)) as usize] as char);
                out.push(TABLE[(b2 & 0x3f) as usize] as char);
            }
            (Some(b1), None) => {
                out.push(TABLE[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
                out.push(TABLE[((b1 & 0x0f) << 2) as usize] as char);
                out.push('=');
            }
            _ => {
                out.push(TABLE[((b0 & 0x03) << 4) as usize] as char);
                out.push('=');
                out.push('=');
            }
        }
        index += 3;
    }
    out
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
            node_id: "http-1".to_string(),
            node_type: "http_request".to_string(),
            node_label: "Fetch".to_string(),
            entry_type: None,
            input_data: json!({}),
            variables: variables.as_object().cloned().unwrap_or_default(),
            secrets: Default::default(),
            idempotency_key: "1:http-1:1".to_string(),
        }
    }

    struct Captured {
        method: String,
        path: String,
        headers: BTreeMap<String, String>,
        body: String,
    }

    async fn spawn_mock(
        status: u16,
        response_body: &'static str,
    ) -> (String, tokio::sync::oneshot::Receiver<Captured>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        let (tx, rx) = tokio::sync::oneshot::channel();
        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.expect("accept");
            let mut buf = vec![0u8; 16_384];
            let n = socket.read(&mut buf).await.expect("read");
            let raw = String::from_utf8_lossy(&buf[..n]).into_owned();
            let captured = parse_request(&raw);
            let reason = if status == 200 { "OK" } else { "ERR" };
            let response = format!(
                "HTTP/1.1 {status} {reason}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{response_body}",
                response_body.len()
            );
            socket.write_all(response.as_bytes()).await.expect("write");
            let _ = tx.send(captured);
        });
        (format!("http://{addr}"), rx)
    }

    fn parse_request(raw: &str) -> Captured {
        let mut parts = raw.split("\r\n\r\n");
        let head = parts.next().unwrap_or("");
        let body = parts.next().unwrap_or("").to_string();
        let mut lines = head.split("\r\n");
        let request_line = lines.next().unwrap_or("");
        let mut request_bits = request_line.split_whitespace();
        let method = request_bits.next().unwrap_or("").to_string();
        let path = request_bits.next().unwrap_or("").to_string();
        let mut headers = BTreeMap::new();
        for line in lines {
            if let Some((name, value)) = line.split_once(':') {
                headers.insert(name.trim().to_ascii_lowercase(), value.trim().to_string());
            }
        }
        Captured {
            method,
            path,
            headers,
            body,
        }
    }

    #[tokio::test]
    async fn get_success_matches_node_output_shape() {
        let (base, rx) = spawn_mock(200, r#"{"result":"success"}"#).await;
        let connector = HttpRequestConnector::new(Duration::from_secs(5)).expect("client");
        let output = connector
            .execute(
                &ctx(json!({})),
                json!({
                    "httpRequestConfig": {
                        "url": format!("{base}/data"),
                        "method": "GET",
                        "headers": "",
                        "body": "",
                        "authType": "none",
                        "authValue": ""
                    }
                }),
            )
            .await
            .expect("execute");
        assert!(output.success);
        assert_eq!(output.data["statusCode"], json!(200));
        assert_eq!(output.data["body"], json!(r#"{"result":"success"}"#));
        assert_eq!(output.data["parsedBody"], json!({"result": "success"}));
        assert_eq!(output.data["status"], json!("success"));
        assert_eq!(output.data["success"], json!(true));
        let captured = rx.await.expect("captured");
        assert_eq!(captured.method, "GET");
        assert_eq!(captured.path, "/data");
    }

    #[tokio::test]
    async fn post_sends_body_and_custom_headers() {
        let (base, rx) = spawn_mock(200, "ok").await;
        let connector = HttpRequestConnector::new(Duration::from_secs(5)).expect("client");
        connector
            .execute(
                &ctx(json!({})),
                json!({
                    "httpRequestConfig": {
                        "url": format!("{base}/data"),
                        "method": "POST",
                        "headers": r#"{"Content-Type": "application/json"}"#,
                        "body": r#"{"key": "value"}"#,
                        "authType": "none",
                        "authValue": ""
                    }
                }),
            )
            .await
            .expect("execute");
        let captured = rx.await.expect("captured");
        assert_eq!(captured.method, "POST");
        assert_eq!(captured.body, r#"{"key": "value"}"#);
        assert_eq!(
            captured.headers.get("content-type").map(String::as_str),
            Some("application/json")
        );
    }

    #[tokio::test]
    async fn bearer_basic_and_api_key_headers() {
        let connector = HttpRequestConnector::new(Duration::from_secs(5)).expect("client");

        let (base, rx) = spawn_mock(200, "ok").await;
        connector
            .execute(
                &ctx(json!({})),
                json!({"httpRequestConfig": {
                    "url": format!("{base}/"),
                    "method": "GET",
                    "authType": "bearer",
                    "authValue": "my-token-123"
                }}),
            )
            .await
            .expect("execute");
        let captured = rx.await.expect("captured");
        assert_eq!(
            captured.headers.get("authorization").map(String::as_str),
            Some("Bearer my-token-123")
        );

        let (base, rx) = spawn_mock(200, "ok").await;
        connector
            .execute(
                &ctx(json!({})),
                json!({"httpRequestConfig": {
                    "url": format!("{base}/"),
                    "method": "GET",
                    "authType": "basic",
                    "authValue": "user:pass"
                }}),
            )
            .await
            .expect("execute");
        let captured = rx.await.expect("captured");
        assert_eq!(
            captured.headers.get("authorization").map(String::as_str),
            Some("Basic dXNlcjpwYXNz")
        );

        let (base, rx) = spawn_mock(200, "ok").await;
        connector
            .execute(
                &ctx(json!({})),
                json!({"httpRequestConfig": {
                    "url": format!("{base}/"),
                    "method": "GET",
                    "authType": "api_key",
                    "authValue": "my-api-key"
                }}),
            )
            .await
            .expect("execute");
        let captured = rx.await.expect("captured");
        assert_eq!(
            captured.headers.get("x-api-key").map(String::as_str),
            Some("my-api-key")
        );
    }

    #[tokio::test]
    async fn http_error_status_still_succeeds() {
        let (base, _rx) = spawn_mock(500, "Server error").await;
        let connector = HttpRequestConnector::new(Duration::from_secs(5)).expect("client");
        let output = connector
            .execute(
                &ctx(json!({})),
                json!({"httpRequestConfig": {
                    "url": format!("{base}/data"),
                    "method": "GET"
                }}),
            )
            .await
            .expect("execute");
        assert!(output.success);
        assert_eq!(output.data["statusCode"], json!(500));
        assert_eq!(output.data["body"], json!("Server error"));
        assert_eq!(output.data["status"], json!("error"));
        assert!(output.data.get("parsedBody").is_none());
    }

    #[tokio::test]
    async fn missing_url_and_invalid_headers_fail() {
        let connector = HttpRequestConnector::new(Duration::from_secs(5)).expect("client");
        let missing = connector
            .execute(
                &ctx(json!({})),
                json!({"httpRequestConfig": { "url": "", "method": "GET" }}),
            )
            .await
            .expect("execute");
        assert!(!missing.success);
        assert_eq!(missing.error.as_deref(), Some("No URL specified"));

        let invalid = connector
            .execute(
                &ctx(json!({})),
                json!({"httpRequestConfig": {
                    "url": "http://127.0.0.1:1/",
                    "method": "GET",
                    "headers": "not valid json"
                }}),
            )
            .await
            .expect("execute");
        assert!(!invalid.success);
        assert!(invalid.error.unwrap_or_default().contains("header"));
    }

    #[tokio::test]
    async fn substitutes_integration_variables() {
        let (base, rx) = spawn_mock(200, "ok").await;
        let connector = HttpRequestConnector::new(Duration::from_secs(5)).expect("client");
        connector
            .execute(
                &ctx(json!({
                    "form": { "path": "items", "token": "secret-token" }
                })),
                json!({"httpRequestConfig": {
                    "url": format!("{base}/{{{{form.path}}}}?keep={{{{missing}}}}"),
                    "method": "GET",
                    "authType": "bearer",
                    "authValue": "{{form.token}}"
                }}),
            )
            .await
            .expect("execute");
        let captured = rx.await.expect("captured");
        assert_eq!(captured.path, "/items?keep={{missing}}");
        assert_eq!(
            captured.headers.get("authorization").map(String::as_str),
            Some("Bearer secret-token")
        );
    }

    #[tokio::test]
    async fn network_error_fails_the_step() {
        let connector = HttpRequestConnector::new(Duration::from_secs(2)).expect("client");
        let output = connector
            .execute(
                &ctx(json!({})),
                json!({"httpRequestConfig": {
                    "url": "http://127.0.0.1:1/",
                    "method": "GET"
                }}),
            )
            .await
            .expect("execute");
        assert!(!output.success);
        assert!(
            output
                .error
                .unwrap_or_default()
                .contains("HTTP request failed")
        );
    }

    #[test]
    fn basic_auth_encoding_matches_node_buffer() {
        assert_eq!(base64_encode(b"user:pass"), "dXNlcjpwYXNz");
    }
}
