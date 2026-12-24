//! sqlx repositories against the Drizzle-owned Zeitflow schema.
//!
//! The worker connects with the direct (unpooled) URL. This crate never runs
//! migrations. Queries are checked at compile time; CI runs
//! `cargo sqlx prepare --check`.

#![forbid(unsafe_code)]

mod error;
mod models;

use chrono::{Duration, Utc};
use serde_json::Value;
use sqlx::postgres::PgPoolOptions;
use sqlx::{PgPool, Postgres, Transaction};
use tracing::info;
use zf_core::{WorkflowConnection, WorkflowNode};

pub use error::StoreError;
pub use models::{
    ConnectionRow, ExecutionRow, JobRow, NodeRow, StepRow, WorkflowGraph, WorkflowRow,
};

pub type StoreResult<T> = Result<T, StoreError>;

#[derive(Clone)]
pub struct Store {
    pool: PgPool,
}

impl Store {
    pub async fn connect(database_url: &str) -> StoreResult<Self> {
        let pool = PgPoolOptions::new()
            .max_connections(5)
            .connect(database_url)
            .await?;
        Ok(Self { pool })
    }

    pub fn from_pool(pool: PgPool) -> Self {
        Self { pool }
    }

    pub fn pool(&self) -> &PgPool {
        &self.pool
    }

    pub async fn get_workflow(&self, workflow_id: i32) -> StoreResult<WorkflowRow> {
        sqlx::query_as!(
            WorkflowRow,
            r#"
            SELECT id, user_id, name, status, engine
            FROM workflows
            WHERE id = $1
            "#,
            workflow_id
        )
        .fetch_optional(&self.pool)
        .await?
        .ok_or_else(|| StoreError::NotFound(format!("workflow {workflow_id} not found")))
    }

    pub async fn load_graph(&self, workflow_id: i32) -> StoreResult<WorkflowGraph> {
        let workflow = self.get_workflow(workflow_id).await?;
        let nodes = sqlx::query_as!(
            NodeRow,
            r#"
            SELECT id, workflow_id, type as "node_type!", label, config, entry_type
            FROM workflow_nodes
            WHERE workflow_id = $1
            ORDER BY created_at, id
            "#,
            workflow_id
        )
        .fetch_all(&self.pool)
        .await?
        .into_iter()
        .map(WorkflowNode::from)
        .collect();
        let connections = sqlx::query_as!(
            ConnectionRow,
            r#"
            SELECT id, from_node_id, to_node_id, source_handle, target_handle
            FROM workflow_connections
            WHERE workflow_id = $1
            ORDER BY id
            "#,
            workflow_id
        )
        .fetch_all(&self.pool)
        .await?
        .into_iter()
        .map(WorkflowConnection::from)
        .collect();
        Ok(WorkflowGraph {
            workflow,
            nodes,
            connections,
        })
    }

    pub async fn get_execution(&self, execution_id: i32) -> StoreResult<ExecutionRow> {
        sqlx::query_as!(
            ExecutionRow,
            r#"
            SELECT id, workflow_id, user_id, status, input_data, output_data, logs, error, engine, entry_node_id
            FROM workflow_executions
            WHERE id = $1
            "#,
            execution_id
        )
        .fetch_optional(&self.pool)
        .await?
        .ok_or_else(|| StoreError::NotFound(format!("execution {execution_id} not found")))
    }

    pub async fn set_execution_status(
        &self,
        execution_id: i32,
        status: &str,
        output_data: Option<&str>,
        logs: Option<&str>,
        error: Option<&str>,
        completed: bool,
    ) -> StoreResult<()> {
        sqlx::query!(
            r#"
            UPDATE workflow_executions
            SET status = $2,
                output_data = COALESCE($3, output_data),
                logs = COALESCE($4, logs),
                error = $5,
                completed_at = CASE WHEN $6 THEN now() ELSE completed_at END
            WHERE id = $1
            "#,
            execution_id,
            status,
            output_data,
            logs,
            error,
            completed
        )
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn enqueue_job(&self, execution_id: i32) -> StoreResult<JobRow> {
        let row = sqlx::query_as!(
            JobRow,
            r#"
            INSERT INTO execution_jobs (execution_id, status)
            VALUES ($1, 'queued')
            RETURNING id, execution_id, status, attempts, max_attempts, run_after, locked_by, locked_at, last_error
            "#,
            execution_id
        )
        .fetch_one(&self.pool)
        .await?;
        Ok(row)
    }

    /// Claim the next queued job. Uses `FOR UPDATE SKIP LOCKED` so two workers
    /// never take the same row. Jobs that already reached `max_attempts` stay
    /// unclaimed so they can be failed instead of looping.
    pub async fn claim_job(&self, worker_id: &str) -> StoreResult<Option<JobRow>> {
        let mut tx = self.pool.begin().await?;
        let claimed = claim_job_tx(&mut tx, worker_id).await?;
        tx.commit().await?;
        Ok(claimed)
    }

    /// Extend a running job's lock so the reaper does not steal a live worker.
    pub async fn heartbeat_job(&self, job_id: i32, worker_id: &str) -> StoreResult<bool> {
        let result = sqlx::query!(
            r#"
            UPDATE execution_jobs
            SET locked_at = now()
            WHERE id = $1
              AND locked_by = $2
              AND status = 'running'
            "#,
            job_id,
            worker_id
        )
        .execute(&self.pool)
        .await?;
        Ok(result.rows_affected() > 0)
    }

    /// Mark queued jobs that already exhausted `max_attempts` as failed.
    pub async fn fail_exhausted_jobs(&self) -> StoreResult<u64> {
        let result = sqlx::query!(
            r#"
            UPDATE execution_jobs
            SET status = 'failed',
                last_error = COALESCE(last_error, 'max attempts exceeded'),
                locked_by = NULL,
                locked_at = NULL
            WHERE status = 'queued'
              AND attempts >= max_attempts
            "#
        )
        .execute(&self.pool)
        .await?;
        Ok(result.rows_affected())
    }

    pub async fn finish_job(
        &self,
        job_id: i32,
        status: &str,
        last_error: Option<&str>,
    ) -> StoreResult<()> {
        sqlx::query!(
            r#"
            UPDATE execution_jobs
            SET status = $2,
                last_error = $3,
                locked_by = NULL,
                locked_at = NULL
            WHERE id = $1
            "#,
            job_id,
            status,
            last_error
        )
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// Re-queue jobs whose lock is older than `timeout`. Jobs that already
    /// reached `max_attempts` become terminal failures instead of looping.
    pub async fn reap_stale_locks(&self, timeout: Duration) -> StoreResult<u64> {
        let cutoff = Utc::now().naive_utc() - timeout;
        let result = sqlx::query!(
            r#"
            UPDATE execution_jobs
            SET status = CASE
                    WHEN attempts >= max_attempts THEN 'failed'
                    ELSE 'queued'
                END,
                locked_by = NULL,
                locked_at = NULL,
                last_error = CASE
                    WHEN attempts >= max_attempts THEN 'max attempts exceeded'
                    ELSE 'stale lock reaped'
                END
            WHERE status = 'running'
              AND locked_at IS NOT NULL
              AND locked_at < $1
            "#,
            cutoff
        )
        .execute(&self.pool)
        .await?;
        let exhausted = self.fail_exhausted_jobs().await?;
        let count = result.rows_affected() + exhausted;
        if count > 0 {
            info!(count, "reaped stale job locks");
        }
        Ok(count)
    }

    pub async fn list_steps(&self, execution_id: i32) -> StoreResult<Vec<StepRow>> {
        let rows = sqlx::query_as!(
            StepRow,
            r#"
            SELECT id, execution_id, node_id, attempt, status, input, output, error, idempotency_key
            FROM execution_steps
            WHERE execution_id = $1
            ORDER BY id
            "#,
            execution_id
        )
        .fetch_all(&self.pool)
        .await?;
        Ok(rows)
    }

    pub async fn latest_step(
        &self,
        execution_id: i32,
        node_id: &str,
    ) -> StoreResult<Option<StepRow>> {
        let row = sqlx::query_as!(
            StepRow,
            r#"
            SELECT id, execution_id, node_id, attempt, status, input, output, error, idempotency_key
            FROM execution_steps
            WHERE execution_id = $1 AND node_id = $2
            ORDER BY attempt DESC
            LIMIT 1
            "#,
            execution_id,
            node_id
        )
        .fetch_optional(&self.pool)
        .await?;
        Ok(row)
    }

    pub async fn insert_step(
        &self,
        execution_id: i32,
        node_id: &str,
        attempt: i32,
        status: &str,
        input: Option<&str>,
        idempotency_key: &str,
    ) -> StoreResult<StepRow> {
        let row = sqlx::query_as!(
            StepRow,
            r#"
            INSERT INTO execution_steps
                (execution_id, node_id, attempt, status, input, idempotency_key, started_at)
            VALUES ($1, $2, $3, $4, $5, $6, now())
            RETURNING id, execution_id, node_id, attempt, status, input, output, error, idempotency_key
            "#,
            execution_id,
            node_id,
            attempt,
            status,
            input,
            idempotency_key
        )
        .fetch_one(&self.pool)
        .await?;
        Ok(row)
    }

    pub async fn finish_step(
        &self,
        step_id: i32,
        status: &str,
        output: Option<&str>,
        error: Option<&str>,
    ) -> StoreResult<()> {
        sqlx::query!(
            r#"
            UPDATE execution_steps
            SET status = $2,
                output = $3,
                error = $4,
                finished_at = now()
            WHERE id = $1
            "#,
            step_id,
            status,
            output,
            error
        )
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn step_by_idempotency_key(&self, key: &str) -> StoreResult<Option<StepRow>> {
        let row = sqlx::query_as!(
            StepRow,
            r#"
            SELECT id, execution_id, node_id, attempt, status, input, output, error, idempotency_key
            FROM execution_steps
            WHERE idempotency_key = $1
            "#,
            key
        )
        .fetch_optional(&self.pool)
        .await?;
        Ok(row)
    }
}

async fn claim_job_tx(
    tx: &mut Transaction<'_, Postgres>,
    worker_id: &str,
) -> StoreResult<Option<JobRow>> {
    let row = sqlx::query_as!(
        JobRow,
        r#"
        UPDATE execution_jobs
        SET status = 'running',
            locked_by = $1,
            locked_at = now(),
            attempts = attempts + 1
        WHERE id = (
            SELECT id
            FROM execution_jobs
            WHERE status = 'queued'
              AND run_after <= now()
              AND attempts < max_attempts
            ORDER BY id
            FOR UPDATE SKIP LOCKED
            LIMIT 1
        )
        RETURNING id, execution_id, status, attempts, max_attempts, run_after, locked_by, locked_at, last_error
        "#,
        worker_id
    )
    .fetch_optional(&mut **tx)
    .await?;
    Ok(row)
}

/// Parse a JSON text column. Empty and missing both mean `{}`.
pub fn parse_json_text(raw: Option<&str>) -> Value {
    match raw {
        Some(text) if !text.is_empty() => serde_json::from_str(text).unwrap_or(Value::Null),
        _ => Value::Object(serde_json::Map::new()),
    }
}
