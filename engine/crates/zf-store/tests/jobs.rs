//! Store tests run only when DATABASE_URL points at a migrated database.

use zf_store::Store;

fn database_url() -> Option<String> {
    std::env::var("DATABASE_URL")
        .ok()
        .filter(|url| !url.is_empty())
}

#[tokio::test]
async fn claim_uses_skip_locked_and_reaper_requeues() {
    let Some(url) = database_url() else {
        return;
    };
    let store = Store::connect(&url).await.expect("connect");

    sqlx::query("DELETE FROM execution_jobs")
        .execute(store.pool())
        .await
        .expect("clear jobs");

    // Need a real execution row because of the foreign key.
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
    let execution_id: i32 = sqlx::query_scalar(
        "INSERT INTO workflow_executions (workflow_id, user_id, status, engine) VALUES ($1, $2, 'queued', 'rust') RETURNING id",
    )
    .bind(workflow_id)
    .bind(&user_id)
    .fetch_one(store.pool())
    .await
    .expect("execution");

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
