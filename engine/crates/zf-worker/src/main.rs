//! Claim jobs with SKIP LOCKED, run the engine, and reap stale locks.
//!
//! Uses `DATABASE_URL_UNPOOLED` when set, otherwise `DATABASE_URL`. Does not
//! run migrations.

#![forbid(unsafe_code)]

use std::sync::Arc;
use std::time::Duration;

use tracing::{error, info, warn};
use zf_connector_node::NodeCallbackConnector;
use zf_engine::{Engine, RunOutcome};
use zf_store::Store;

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_timer(tracing_subscriber::fmt::time::ChronoUtc::rfc_3339())
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .init();

    if let Err(error) = run().await {
        error!(%error, "worker exited");
        std::process::exit(1);
    }
}

async fn run() -> Result<(), String> {
    let database_url = std::env::var("DATABASE_URL_UNPOOLED")
        .or_else(|_| std::env::var("ZF_DATABASE_URL"))
        .or_else(|_| std::env::var("DATABASE_URL"))
        .map_err(|_| "DATABASE_URL_UNPOOLED or DATABASE_URL is required".to_string())?;
    let callback_url = std::env::var("ZF_CALLBACK_URL")
        .unwrap_or_else(|_| "http://localhost:3000/api/internal/execute-node".to_string());
    let secret = std::env::var("ZF_INTERNAL_SECRET")
        .map_err(|_| "ZF_INTERNAL_SECRET is required".to_string())?;
    let worker_id = std::env::var("ZF_WORKER_ID")
        .unwrap_or_else(|_| format!("zf-worker-{}", std::process::id()));
    let poll_ms = env_u64("ZF_POLL_MS", 1000);
    let lock_timeout_secs = env_u64("ZF_LOCK_TIMEOUT_SECS", 300);
    let reap_every_ms = env_u64("ZF_REAP_MS", 15_000);
    let heartbeat_secs = env_u64("ZF_HEARTBEAT_SECS", (lock_timeout_secs / 3).max(10));

    let store = Store::connect(&database_url)
        .await
        .map_err(|err| err.to_string())?;
    let fallback =
        NodeCallbackConnector::new(callback_url, secret).map_err(|err| err.to_string())?;
    let engine = Engine::new(store.clone(), Arc::new(fallback));

    info!(%worker_id, "zf-worker started");

    let shutdown = shutdown_signal();
    tokio::pin!(shutdown);

    let mut last_reap = tokio::time::Instant::now();
    loop {
        tokio::select! {
            result = &mut shutdown => {
                result?;
                info!("shutting down");
                return Ok(());
            }
            _ = tokio::time::sleep(Duration::from_millis(poll_ms)) => {}
        }

        if last_reap.elapsed() >= Duration::from_millis(reap_every_ms) {
            match store
                .reap_stale_locks(chrono::Duration::seconds(lock_timeout_secs as i64))
                .await
            {
                Ok(count) if count > 0 => info!(count, "requeued stale jobs"),
                Ok(_) => {}
                Err(err) => warn!(%err, "reaper failed"),
            }
            last_reap = tokio::time::Instant::now();
        }

        let job = match store.claim_job(&worker_id).await {
            Ok(job) => job,
            Err(err) => {
                warn!(%err, "claim failed");
                continue;
            }
        };
        let Some(job) = job else {
            continue;
        };

        if job.attempts > job.max_attempts {
            warn!(
                job_id = job.id,
                attempts = job.attempts,
                max_attempts = job.max_attempts,
                "job exceeded max attempts"
            );
            if let Err(err) = store
                .finish_job(job.id, "failed", Some("max attempts exceeded"))
                .await
            {
                error!(%err, job_id = job.id, "failed to mark exhausted job");
            }
            continue;
        }

        info!(
            job_id = job.id,
            execution_id = job.execution_id,
            "claimed job"
        );

        let heartbeat = spawn_heartbeat(store.clone(), job.id, worker_id.clone(), heartbeat_secs);
        let outcome = engine.run_execution(job.execution_id).await;
        heartbeat.abort();

        match outcome {
            Ok(RunOutcome::Completed) | Ok(RunOutcome::PausedForReview) => {
                if let Err(err) = store.finish_job(job.id, "done", None).await {
                    error!(%err, job_id = job.id, "failed to mark job done");
                }
            }
            Ok(RunOutcome::Failed) => {
                if let Err(err) = store
                    .finish_job(job.id, "failed", Some("execution failed"))
                    .await
                {
                    error!(%err, job_id = job.id, "failed to mark job failed");
                }
            }
            Err(err) => {
                error!(%err, job_id = job.id, "engine error");
                let _ = store
                    .finish_job(job.id, "failed", Some(&err.to_string()))
                    .await;
            }
        }
    }
}

fn spawn_heartbeat(
    store: Store,
    job_id: i32,
    worker_id: String,
    heartbeat_secs: u64,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(heartbeat_secs.max(1)));
        interval.tick().await;
        loop {
            interval.tick().await;
            match store.heartbeat_job(job_id, &worker_id).await {
                Ok(true) => {}
                Ok(false) => {
                    warn!(job_id, "heartbeat lost job lock");
                    break;
                }
                Err(err) => warn!(%err, job_id, "heartbeat failed"),
            }
        }
    })
}

fn env_u64(name: &str, default: u64) -> u64 {
    std::env::var(name)
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(default)
}

/// Wait for Ctrl+C (`SIGINT`) or, on Unix, `SIGTERM`.
///
/// Fly.io sends `SIGTERM` on deploy and machine stop. The poll loop holds this
/// future across iterations so a signal that arrives while a job is running is
/// observed as soon as that job finishes, instead of killing the process.
async fn shutdown_signal() -> Result<(), String> {
    #[cfg(unix)]
    {
        let mut sigterm = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            .map_err(|err| format!("failed to listen for SIGTERM: {err}"))?;
        tokio::select! {
            result = tokio::signal::ctrl_c() => {
                result.map_err(|err| format!("failed to listen for SIGINT: {err}"))?;
            }
            received = sigterm.recv() => {
                if received.is_none() {
                    return Err("SIGTERM listener closed".to_string());
                }
            }
        }
        Ok(())
    }

    #[cfg(not(unix))]
    {
        tokio::signal::ctrl_c()
            .await
            .map_err(|err| format!("failed to listen for ctrl_c: {err}"))
    }
}
