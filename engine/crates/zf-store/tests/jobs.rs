//! Store tests run only when DATABASE_URL points at a migrated database.

use tokio::sync::Mutex;
use zf_store::Store;

static STORE_TEST_LOCK: Mutex<()> = Mutex::const_new(());

fn database_url() -> Option<String> {
    std::env::var("DATABASE_URL")
        .ok()
        .filter(|url| !url.is_empty())
}

async fn seed_execution(store: &Store) -> i32 {
    sqlx::query("DELETE FROM execution_jobs")
        .execute(store.pool())
        .await
        .expect("clear jobs");

    let user_id = format!("store-test-{}", std::process::id());
    sqlx::query("INSERT INTO users (id, email) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING")
        .bind(&user_id)
        .bind(format!("{user_id}@example.test"))
        .execute(store.pool())
        .await
        .expect("user");
    let workflow_id: i32 = sqlx::query_scalar(
        "INSERT INTO workflows (user_id, name, status, updated_at) VALUES ($1, 'store-test', 'draft', now()) RETURNING id",
    )
    .bind(&user_id)
    .fetch_one(store.pool())
    .await
    .expect("workflow");
    sqlx::query_scalar(
        "INSERT INTO workflow_executions (workflow_id, user_id, status, engine) VALUES ($1, $2, 'queued', 'rust') RETURNING id",
    )
    .bind(workflow_id)
    .bind(&user_id)
    .fetch_one(store.pool())
    .await
    .expect("execution")
}

#[tokio::test]
async fn claim_uses_skip_locked_and_reaper_requeues() {
    let Some(url) = database_url() else {
        return;
    };
    let _guard = STORE_TEST_LOCK.lock().await;
    let store = Store::connect(&url).await.expect("connect");
    let execution_id = seed_execution(&store).await;

    let job = store.enqueue_job(execution_id).await.expect("enqueue");
    let claimed = store
        .claim_job("worker-a")
        .await
        .expect("claim")
        .expect("job");
    assert_eq!(claimed.id, job.id);
    assert_eq!(claimed.status, "running");

    let second = store.claim_job("worker-b").await.expect("second claim");
    assert!(second.is_none());

    sqlx::query(
        "UPDATE execution_jobs SET locked_at = now() - interval '10 minutes' WHERE id = $1",
    )
    .bind(job.id)
    .execute(store.pool())
    .await
    .expect("age lock");

    let reaped = store
        .reap_stale_locks(chrono::Duration::seconds(60))
        .await
        .expect("reap");
    assert_eq!(reaped, 1);

    let reclaimed = store
        .claim_job("worker-c")
        .await
        .expect("reclaim")
        .expect("job");
    assert_eq!(reclaimed.id, job.id);
}

#[tokio::test]
async fn heartbeat_extends_lock_so_reaper_leaves_live_jobs() {
    let Some(url) = database_url() else {
        return;
    };
    let _guard = STORE_TEST_LOCK.lock().await;
    let store = Store::connect(&url).await.expect("connect");
    let execution_id = seed_execution(&store).await;
    let job = store.enqueue_job(execution_id).await.expect("enqueue");
    store
        .claim_job("worker-live")
        .await
        .expect("claim")
        .expect("job");

    sqlx::query(
        "UPDATE execution_jobs SET locked_at = now() - interval '10 minutes' WHERE id = $1",
    )
    .bind(job.id)
    .execute(store.pool())
    .await
    .expect("age lock");

    let beat = store
        .heartbeat_job(job.id, "worker-live")
        .await
        .expect("heartbeat");
    assert!(beat);

    let reaped = store
        .reap_stale_locks(chrono::Duration::seconds(60))
        .await
        .expect("reap");
    assert_eq!(reaped, 0);

    let stolen = store.claim_job("worker-thief").await.expect("claim");
    assert!(stolen.is_none());
}

#[tokio::test]
async fn exhausted_jobs_fail_instead_of_looping() {
    let Some(url) = database_url() else {
        return;
    };
    let _guard = STORE_TEST_LOCK.lock().await;
    let store = Store::connect(&url).await.expect("connect");
    let execution_id = seed_execution(&store).await;
    let job = store.enqueue_job(execution_id).await.expect("enqueue");

    sqlx::query(
        "UPDATE execution_jobs SET status = 'running', attempts = max_attempts, locked_by = 'worker-a', locked_at = now() - interval '10 minutes' WHERE id = $1",
    )
    .bind(job.id)
    .execute(store.pool())
    .await
    .expect("exhaust");

    let reaped = store
        .reap_stale_locks(chrono::Duration::seconds(60))
        .await
        .expect("reap");
    assert!(reaped >= 1);

    let status: String = sqlx::query_scalar("SELECT status FROM execution_jobs WHERE id = $1")
        .bind(job.id)
        .fetch_one(store.pool())
        .await
        .expect("status");
    assert_eq!(status, "failed");

    let claimed = store.claim_job("worker-b").await.expect("claim");
    assert!(claimed.is_none());
}
