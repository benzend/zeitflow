use chrono::NaiveDateTime;
use serde::{Deserialize, Serialize};
use zf_core::{WorkflowConnection, WorkflowNode};

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct WorkflowRow {
    pub id: i32,
    pub user_id: String,
    pub name: String,
    pub status: String,
    pub engine: String,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct NodeRow {
    pub id: String,
    pub workflow_id: i32,
    pub node_type: String,
    pub label: String,
    pub config: Option<String>,
    pub entry_type: Option<String>,
}

impl From<NodeRow> for WorkflowNode {
    fn from(row: NodeRow) -> Self {
        Self {
            id: row.id,
            node_type: row.node_type,
            label: row.label,
            entry_type: row.entry_type,
            config: row.config,
        }
    }
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct ConnectionRow {
    pub id: i32,
    pub from_node_id: String,
    pub to_node_id: String,
    pub source_handle: Option<String>,
    pub target_handle: Option<String>,
}

impl From<ConnectionRow> for WorkflowConnection {
    fn from(row: ConnectionRow) -> Self {
        Self {
            id: row.id.to_string(),
            from_node_id: row.from_node_id,
            to_node_id: row.to_node_id,
            source_handle: row.source_handle,
            target_handle: row.target_handle,
        }
    }
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct ExecutionRow {
    pub id: i32,
    pub workflow_id: i32,
    pub user_id: String,
    pub status: String,
    pub input_data: Option<String>,
    pub output_data: Option<String>,
    pub logs: Option<String>,
    pub error: Option<String>,
    pub engine: String,
    pub entry_node_id: Option<String>,
}

impl ExecutionRow {
    /// Existing rows used `pending` before the queue existed. Treat that as queued.
    pub fn normalized_status(&self) -> &str {
        if self.status == "pending" {
            "queued"
        } else {
            &self.status
        }
    }
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct JobRow {
    pub id: i32,
    pub execution_id: i32,
    pub status: String,
    pub attempts: i32,
    pub max_attempts: i32,
    pub run_after: NaiveDateTime,
    pub locked_by: Option<String>,
    pub locked_at: Option<NaiveDateTime>,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, sqlx::FromRow, Serialize, Deserialize)]
pub struct StepRow {
    pub id: i32,
    pub execution_id: i32,
    pub node_id: String,
    pub attempt: i32,
    pub status: String,
    pub input: Option<String>,
    pub output: Option<String>,
    pub error: Option<String>,
    pub idempotency_key: String,
}

#[derive(Debug, Clone)]
pub struct WorkflowGraph {
    pub workflow: WorkflowRow,
    pub nodes: Vec<WorkflowNode>,
    pub connections: Vec<WorkflowConnection>,
}
