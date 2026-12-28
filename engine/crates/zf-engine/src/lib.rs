//! Step-by-step executor. Each node is persisted before and after it runs.
//! Review nodes pause the execution. External callbacks are never auto-retried
//! when delivery is uncertain.

#![forbid(unsafe_code)]

mod error;
mod native;
mod registry;
mod secrets;

use std::collections::HashMap;
use std::sync::Arc;

use registry::is_builtin_native;
use secrets::{collect_secrets, decrypt_config_secrets};
use serde_json::{Map, Value, json};
use tracing::{info, warn};
use zf_connector_api::{
    Connector, ConnectorError, ConnectorOutput, ExecutionContext, SideEffectClass,
};
use zf_core::graph::{self, Walk};
use zf_core::{WorkflowNode, collect_available_variables, parse_config};
use zf_store::{StepRow, Store, parse_json_text};

pub use error::ExecError;
pub use native::{ConditionConnector, EntryConnector, ReviewConnector};
pub use registry::{native_connectors_enabled, native_connectors_enabled_from};

pub struct Engine {
    store: Store,
    connectors: HashMap<String, Arc<dyn Connector>>,
    fallback: Arc<dyn Connector>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RunOutcome {
    Completed,
    PausedForReview,
    Failed,
}

impl Engine {
    pub fn new(store: Store, fallback: Arc<dyn Connector>) -> Self {
        let mut connectors: HashMap<String, Arc<dyn Connector>> = HashMap::new();
        connectors.insert("entry".to_string(), Arc::new(EntryConnector));
        connectors.insert("condition".to_string(), Arc::new(ConditionConnector));
        connectors.insert("review".to_string(), Arc::new(ReviewConnector));
        Self {
            store,
            connectors,
            fallback,
        }
    }

    pub fn register(&mut self, connector: Arc<dyn Connector>) {
        self.connectors
            .insert(connector.id().to_string(), connector);
    }

    pub async fn run_execution(&self, execution_id: i32) -> Result<RunOutcome, ExecError> {
        let execution = self.store.get_execution(execution_id).await?;
        let graph = self.store.load_graph(execution.workflow_id).await?;
        let input_data = parse_json_text(execution.input_data.as_deref());
        let entry_node_id = execution.entry_node_id.as_deref();

        self.store
            .set_execution_status(execution_id, "running", None, None, None, false)
            .await?;

        let prepared = graph::prepare(&graph.nodes, &graph.connections, entry_node_id)?;
        let mut walk = graph::start_walk(prepared);
        let mut output_data = restore_outputs(&self.store.list_steps(execution_id).await?);
        let mut logs: Vec<Value> = parse_logs(execution.logs.as_deref());

        loop {
            let node = match graph::shift_ready(&mut walk) {
                Ok(Some(node)) => node,
                Ok(None) => break,
                Err(error) => {
                    return self
                        .fail(execution_id, &output_data, &logs, &error.to_string())
                        .await;
                }
            };

            match self
                .run_node(
                    execution_id,
                    execution.workflow_id,
                    &execution.user_id,
                    &node,
                    &graph.nodes,
                    &graph.connections,
                    &input_data,
                    &mut output_data,
                    &mut logs,
                )
                .await
            {
                Ok(NodeResult::Paused) => {
                    let output_json =
                        serde_json::to_string(&output_data).unwrap_or_else(|_| "{}".into());
                    let logs_json = serde_json::to_string(&logs).unwrap_or_else(|_| "[]".into());
                    self.store
                        .set_execution_status(
                            execution_id,
                            "paused_for_review",
                            Some(&output_json),
                            Some(&logs_json),
                            None,
                            false,
                        )
                        .await?;
                    return Ok(RunOutcome::PausedForReview);
                }
                Ok(NodeResult::Continue) => {}
                Err(error) => {
                    return self
                        .fail(execution_id, &output_data, &logs, &error.to_string())
                        .await;
                }
            }

            let node_output = output_data.get(&node.id);
            if let Err(error) = advance(&mut walk, &node, node_output) {
                return self
                    .fail(execution_id, &output_data, &logs, &error.to_string())
                    .await;
            }
        }

        if let Some(message) = graph::unfinished_message(&graph.nodes, &walk.queued, &walk.executed)
        {
            return self.fail(execution_id, &output_data, &logs, &message).await;
        }

        let output_json = serde_json::to_string(&output_data).unwrap_or_else(|_| "{}".into());
        let logs_json = serde_json::to_string(&logs).unwrap_or_else(|_| "[]".into());
        self.store
            .set_execution_status(
                execution_id,
                "completed",
                Some(&output_json),
                Some(&logs_json),
                None,
                true,
            )
            .await?;
        Ok(RunOutcome::Completed)
    }

    async fn fail(
        &self,
        execution_id: i32,
        output_data: &Map<String, Value>,
        logs: &[Value],
        error: &str,
    ) -> Result<RunOutcome, ExecError> {
        let output_json = serde_json::to_string(output_data).unwrap_or_else(|_| "{}".into());
        let logs_json = serde_json::to_string(logs).unwrap_or_else(|_| "[]".into());
        self.store
            .set_execution_status(
                execution_id,
                "failed",
                Some(&output_json),
                Some(&logs_json),
                Some(error),
                true,
            )
            .await?;
        Ok(RunOutcome::Failed)
    }

    #[allow(clippy::too_many_arguments)]
    async fn run_node(
        &self,
        execution_id: i32,
        workflow_id: i32,
        user_id: &str,
        node: &WorkflowNode,
        nodes: &[WorkflowNode],
        connections: &[zf_core::WorkflowConnection],
        input_data: &Value,
        output_data: &mut Map<String, Value>,
        logs: &mut Vec<Value>,
    ) -> Result<NodeResult, ExecError> {
        if let Some(existing) = self.store.latest_step(execution_id, &node.id).await? {
            match existing.status.as_str() {
                "succeeded" => {
                    apply_step_output(node, input_data, output_data, existing.output.as_deref());
                    return Ok(NodeResult::Continue);
                }
                "paused" => return Ok(NodeResult::Paused),
                "delivery_uncertain" => {
                    let message = existing.error.clone().unwrap_or_else(|| {
                        format!("step {} delivery is uncertain; not retried", node.id)
                    });
                    return Err(ExecError::Failed(message));
                }
                "running" => {
                    let connector = self.connector_for(&node.node_type);
                    if connector.side_effects() == SideEffectClass::External {
                        let message = format!(
                            "step {} may have reached an external provider; not retried",
                            node.id
                        );
                        self.store
                            .finish_step(existing.id, "delivery_uncertain", None, Some(&message))
                            .await?;
                        return Err(ExecError::Failed(message));
                    }
                }
                "failed" | "skipped" | "pending" => {}
                other => {
                    return Err(ExecError::Failed(format!(
                        "unknown step status {other} for node {}",
                        node.id
                    )));
                }
            }
        }

        let parsed = parse_config(node.config.as_deref()).map_err(ExecError::Failed)?;
        let available =
            collect_available_variables(&node.id, connections, nodes, input_data, output_data)
                .map_err(ExecError::Failed)?;

        let connector = self.connector_for(&node.node_type);
        let native_io = !is_builtin_native(&node.node_type)
            && native_connectors_enabled()
            && self.connectors.contains_key(&node.node_type);
        let exec_cfg = if native_io {
            decrypt_config_secrets(&parsed).map_err(ExecError::Failed)?
        } else {
            parsed.clone()
        };
        let attempt = self
            .store
            .latest_step(execution_id, &node.id)
            .await?
            .map(|step| step.attempt + 1)
            .unwrap_or(1);
        let idempotency_key = format!("{execution_id}:{}:{attempt}", node.id);
        let input_json = serde_json::to_string(&json!({
            "config": parsed,
            "variables": available,
        }))
        .unwrap_or_else(|_| "{}".into());

        let step = self
            .store
            .insert_step(
                execution_id,
                &node.id,
                attempt,
                "running",
                Some(&input_json),
                &idempotency_key,
            )
            .await?;

        let ctx = ExecutionContext {
            execution_id,
            workflow_id,
            user_id: user_id.to_string(),
            node_id: node.id.clone(),
            node_type: node.node_type.clone(),
            node_label: node.label.clone(),
            entry_type: node.entry_type.clone(),
            input_data: input_data.clone(),
            variables: available,
            secrets: if native_io {
                collect_secrets(&exec_cfg)
            } else {
                Default::default()
            },
            idempotency_key: idempotency_key.clone(),
        };

        let result = connector.execute(&ctx, exec_cfg).await;
        match result {
            Ok(output) if output.pause_for_review => {
                self.store
                    .finish_step(step.id, "paused", Some("{}"), None)
                    .await?;
                logs.push(log_entry(node, "paused for review"));
                info!(node_id = %node.id, "execution paused for review");
                Ok(NodeResult::Paused)
            }
            Ok(output) if output.success => {
                let stored = stored_output(node, &output);
                let stored_json = serde_json::to_string(&stored).unwrap_or_else(|_| "{}".into());
                self.store
                    .finish_step(step.id, "succeeded", Some(&stored_json), None)
                    .await?;
                apply_step_output(node, input_data, output_data, Some(&stored_json));
                logs.push(log_entry(node, "succeeded"));
                Ok(NodeResult::Continue)
            }
            Ok(output) => {
                let error = output
                    .error
                    .unwrap_or_else(|| "connector returned success=false".to_string());
                self.store
                    .finish_step(step.id, "failed", None, Some(&error))
                    .await?;
                logs.push(log_entry(node, &error));
                Err(ExecError::Failed(error))
            }
            Err(ConnectorError::UncertainDelivery(message)) => {
                self.store
                    .finish_step(step.id, "delivery_uncertain", None, Some(&message))
                    .await?;
                warn!(node_id = %node.id, "uncertain delivery; not retrying");
                Err(ExecError::Failed(message))
            }
            Err(ConnectorError::Failed(message)) => {
                if connector.side_effects() == SideEffectClass::None && attempt < 3 {
                    self.store
                        .finish_step(step.id, "failed", None, Some(&message))
                        .await?;
                    // Native steps may retry immediately with a new attempt.
                    return Box::pin(self.run_node(
                        execution_id,
                        workflow_id,
                        user_id,
                        node,
                        nodes,
                        connections,
                        input_data,
                        output_data,
                        logs,
                    ))
                    .await;
                }
                self.store
                    .finish_step(step.id, "failed", None, Some(&message))
                    .await?;
                Err(ExecError::Failed(message))
            }
        }
    }

    fn connector_for(&self, node_type: &str) -> Arc<dyn Connector> {
        registry::lookup_connector(
            &self.connectors,
            &self.fallback,
            node_type,
            native_connectors_enabled(),
        )
    }
}

enum NodeResult {
    Continue,
    Paused,
}

fn stored_output(node: &WorkflowNode, output: &ConnectorOutput) -> Value {
    if node.node_type == "entry" {
        return output.data.clone();
    }
    if node.node_type == "ai" {
        return output.data.clone();
    }
    match &output.data {
        Value::Object(map) if map.contains_key("success") => output.data.clone(),
        Value::Object(map) => {
            let mut wrapped = map.clone();
            wrapped.insert("success".to_string(), Value::Bool(true));
            Value::Object(wrapped)
        }
        other => json!({ "success": true, "data": other }),
    }
}

fn apply_step_output(
    node: &WorkflowNode,
    input_data: &Value,
    output_data: &mut Map<String, Value>,
    output: Option<&str>,
) {
    if node.node_type == "entry" {
        if matches!(node.entry_type.as_deref(), Some("api" | "form" | "webhook")) {
            zf_core::apply_entry_output(output_data, input_data);
        }
        return;
    }
    if let Some(raw) = output {
        output_data.insert(node.id.clone(), parse_json_text(Some(raw)));
    }
}

fn restore_outputs(steps: &[StepRow]) -> Map<String, Value> {
    let mut output_data = Map::new();
    for step in steps {
        if step.status != "succeeded" {
            continue;
        }
        if let Some(raw) = step.output.as_deref() {
            let value = parse_json_text(Some(raw));
            if let Value::Object(map) = &value
                && map.contains_key("userInput")
            {
                for (key, item) in map {
                    output_data.insert(key.clone(), item.clone());
                }
            } else {
                output_data.insert(step.node_id.clone(), value);
            }
        }
    }
    output_data
}

fn parse_logs(raw: Option<&str>) -> Vec<Value> {
    match raw {
        Some(text) if !text.is_empty() => serde_json::from_str(text).unwrap_or_default(),
        _ => Vec::new(),
    }
}

fn log_entry(node: &WorkflowNode, message: &str) -> Value {
    json!({
        "timestamp": chrono_like_now(),
        "level": "info",
        "integrationId": node.node_type,
        "nodeId": node.id,
        "message": message,
    })
}

fn chrono_like_now() -> String {
    // RFC3339 without pulling chrono into this crate's public API surface.
    // Store already depends on chrono; keep engine logs as a simple unix stamp
    // if formatting is unavailable. Use a stable placeholder the UI can show.
    use std::time::{SystemTime, UNIX_EPOCH};
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!("{secs}")
}

fn advance(
    walk: &mut Walk,
    node: &WorkflowNode,
    node_output: Option<&Value>,
) -> Result<(), zf_core::EngineError> {
    let all = walk.adjacency.get(&node.id).cloned().unwrap_or_default();
    let outgoing = graph::outgoing_connections(node, &all, node_output)?;
    graph::enqueue_successors(
        &outgoing,
        &mut walk.indegree,
        &mut walk.ready,
        &mut walk.queued,
    )
}
