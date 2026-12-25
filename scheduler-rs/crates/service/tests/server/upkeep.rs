//! What the scheduler deletes from the store.

use crate::host::{Roads, small};
use crate::replica::{Replica, id};
use service::settings::Settings;
use service::store::Store;

#[tokio::test]
#[ignore = "needs a database"]
async fn deletes_what_is_old() {
    let replica = Replica::new("upkeep", &Roads::new("map"), &[("SCHEDULER_RETENTION_DAYS", "40")]).await;
    replica.work();
    let (old, new) = (small("omaha"), small("omaha"));
    for (request, age) in [(&old, 41), (&new, 39)] {
        replica.queue(request).await;
        assert_eq!(replica.end(request).await.0, 201);
        for (table, column) in
            [("api_request", "completedAt"), ("api_daily_proposal", "createdAt"), ("api_daily_job", "finishedAt")]
        {
            let change = format!(
                r#"UPDATE {table} SET "{column}" = clock_timestamp() - INTERVAL '{age} days' WHERE "requestId" = $1"#
            );
            assert_eq!(replica.host.database.execute(&change, &[&id(request)]).await.expect("the store"), 1);
        }
    }
    let change = r#"UPDATE road_route_cache SET "fetchedAt" = clock_timestamp() - INTERVAL '1 day' * CASE
        WHEN id IN (SELECT id FROM road_route_cache LIMIT 14) THEN 31 ELSE 29 END"#;
    assert_eq!(replica.host.database.execute(change, &[]).await.expect("the store"), 54);
    let left = async || {
        let count = "SELECT count(*) FROM road_route_cache";
        replica.host.database.query_one(count, &[]).await.expect("the store").get::<_, i64>(0)
    };
    replica.scheduler.clean_up().await;
    assert_eq!(replica.number("scheduler_retention_deleted_total"), Some(3.0));
    replica.ask(&old).await.problem(404, "NOT_FOUND", None);
    assert_eq!(replica.ask(&new).await.json()["result"]["status"], 201);
    assert_eq!(left().await, 40);

    // Of more roads than may be kept the newest stay, and those that are as old as the first one too many.
    let change = r#"UPDATE road_route_cache SET "fetchedAt" = clock_timestamp() - other.rank * INTERVAL '1 minute'
        FROM (SELECT id, row_number() OVER () AS rank FROM road_route_cache) other WHERE other.id = road_route_cache.id"#;
    replica.host.database.execute(change, &[]).await.expect("the store");
    let settings = Settings::read(|name| replica.variables.get(name).cloned()).map_err(|what| panic!("{what}"));
    let store = Store::new(settings.expect("settings").database, 1);
    assert_eq!(store.purge_roads(30, 1_000).await, Ok(0));
    assert_eq!((store.purge_roads(30, 30).await, left().await), (Ok(9), 31));
}
