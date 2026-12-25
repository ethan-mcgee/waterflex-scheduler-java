//! What the scheduler is started with. The variables have the names that the Java scheduler gives them, so both run from
//! one deployment file.

use crate::http::Base;
use crate::queue::Queue;
use std::collections::BTreeMap;
use std::ops::RangeInclusive;
use std::str::FromStr;
use std::thread::available_parallelism;
use std::time::Duration;
use tokio::sync::Notify;
use tokio_postgres::Config;

/// What a replica is deployed for. Every replica answers every call, so a proxy that sends one to the wrong pool still gets
/// the right answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Role {
    /// The calls that somebody waits for. It leaves the queue to other replicas.
    Booking,
    /// Proposals, and the queue.
    Daily,
    /// Both, as one replica alone has to.
    All,
}

impl Role {
    /// Its name in the settings, in the metrics and for `/health`.
    #[must_use]
    pub fn name(self) -> &'static str {
        match self {
            Self::Booking => "booking",
            Self::Daily => "daily",
            Self::All => "all",
        }
    }

    fn find(name: &str) -> Option<Self> {
        [Self::Booking, Self::Daily, Self::All].into_iter().find(|role| role.name().eq_ignore_ascii_case(name))
    }
}

/// The settings.
pub struct Settings {
    /// `SCHEDULER_ROLE`: what this replica is deployed for.
    pub role: Role,
    /// `SERVER_PORT`: where the API listens.
    pub port: u16,
    /// `MANAGEMENT_PORT`: where the metrics are, which are not for hosts.
    pub management_port: u16,
    /// `JDBC_DATABASE_URL`, `DATABASE_USER` and `DATABASE_PASSWORD`: the scheduler's own database.
    pub database: Config,
    /// `SCHEDULER_DB_POOL_SIZE`: the most connections to it.
    pub connections: usize,
    /// `ROUTING_METRO_URLS`: the routing service of each metro, with all its replicas.
    pub metros: BTreeMap<String, Vec<Base>>,
    /// `ROUTING_AUTH_TOKEN`: what the routing services want to see.
    pub routing_token: Option<String>,
    /// `NOMINATIM_URL`, when `GEOCODING_MODE` is `NOMINATIM`: where addresses are looked up.
    pub geocoder: Option<Base>,
    /// `SCHEDULER_SEARCH_BACKGROUND_LIMIT`: how many calculations run at once.
    pub searches: usize,
    /// `SCHEDULER_INSERTIONS_CONCURRENT_LIMIT`: how many insertions are worked out at once, beside the calculations.
    pub insertions: usize,
    /// `SCHEDULER_BOOKING_CONCURRENT_LIMIT`: how many searches for offers are worked on at once, beside both.
    pub bookings: usize,
    /// `SCHEDULER_BOOKING_REFINEMENT_MS`: how long the second pass of such a search may take when it could be left out,
    /// unless the client has chosen that. With 0 it is left out.
    pub refinement: Duration,
    /// `SCHEDULER_BOOKING_PUBLISH_RESERVE_MS`: how much of its time such a search keeps for storing its offers.
    pub storing: Duration,
    /// `SCHEDULER_SEARCH_THREADS`: how many threads each of them has. By default they share the processors.
    pub threads: usize,
    /// `SCHEDULER_DAILY_QUEUE_WORKERS`, `_POLL_MS`, `_MAX_WAIT_MINUTES` and `_TENANT_LIMIT`: how the queue is worked off.
    pub queue: Queue,
    /// `SCHEDULER_DAILY_QUEUE_DRAIN_MS`: how long queued requests in progress may go on once the scheduler is told to stop.
    pub drain: Duration,
    /// `SCHEDULER_SHUTDOWN_GRACE`: how long calls in progress may go on after that.
    pub grace: Duration,
    /// `SCHEDULER_RETENTION_DAYS`: how many days the store keeps requests and answers.
    pub retention: i32,
    /// `LOGGING_STRUCTURED_FORMAT_CONSOLE`: whether the log is written in JSON, as `ecs` wants it.
    pub structured: bool,
    /// `SCHEDULER_RELEASE`: the release that this is.
    pub release: String,
    /// `SCHEDULER_REVISION`: the commit it was built from.
    pub revision: String,
}

impl Settings {
    /// Reads the settings. `variable` tells the value of an environment variable; an empty one counts as not set.
    ///
    /// # Errors
    /// With a sentence for the operator that names the variable.
    pub fn read(variable: impl Fn(&str) -> Option<String>) -> Result<Self, String> {
        let set = |name: &str| variable(name).map(|value| value.trim().to_owned()).filter(|value| !value.is_empty());
        let text = |name: &str, default: &str| set(name).unwrap_or_else(|| default.into());
        let role = text("SCHEDULER_ROLE", "all");
        let role =
            Role::find(&role).ok_or_else(|| format!("SCHEDULER_ROLE must be booking, daily or all and is {role}"))?;
        let database = text("JDBC_DATABASE_URL", "jdbc:postgresql://localhost:5433/waterflex");
        let mut database = postgres(&database).ok_or_else(|| {
            format!("JDBC_DATABASE_URL must be jdbc:postgresql://<host>:<port>/<database> and is {database}")
        })?;
        database.user(text("DATABASE_USER", "waterflex")).password(text("DATABASE_PASSWORD", "waterflex"));
        let routing_token = set("ROUTING_AUTH_TOKEN");
        if routing_token
            .as_ref()
            .is_some_and(|token| token.len() < 32 || !token.bytes().all(|byte| byte.is_ascii_graphic()))
        {
            return Err("ROUTING_AUTH_TOKEN must have at least 32 characters and no spaces".into());
        }
        let geocoder = match text("GEOCODING_MODE", "COORDINATES_REQUIRED").as_str() {
            "COORDINATES_REQUIRED" => None,
            "NOMINATIM" => {
                let url = text("NOMINATIM_URL", "http://localhost:8082");
                Some(Base::parse(&url).ok_or_else(|| format!("NOMINATIM_URL must be an http URL and is {url}"))?)
            }
            mode => return Err(format!("GEOCODING_MODE must be COORDINATES_REQUIRED or NOMINATIM and is {mode}")),
        };
        let structured = match set("LOGGING_STRUCTURED_FORMAT_CONSOLE").as_deref() {
            None => false,
            Some("ecs") => true,
            Some(form) => {
                return Err(format!("LOGGING_STRUCTURED_FORMAT_CONSOLE must be ecs or not set and is {form}"));
            }
        };
        if set("SCHEDULER_RETENTION_DAYS").is_none() {
            return Err(
                "SCHEDULER_RETENTION_DAYS is required: how many days the store keeps requests and answers".into()
            );
        }
        let millis = |name, default, range| whole(set, name, default, range).map(Duration::from_millis);
        let workers = whole(set, "SCHEDULER_DAILY_QUEUE_WORKERS", 1, 0..=8)?;
        let queue = Queue {
            workers: if role == Role::Booking { 0 } else { workers },
            name: text("HOSTNAME", "scheduler"),
            poll: millis("SCHEDULER_DAILY_QUEUE_POLL_MS", 500, 50..=60_000)?,
            longest_wait: Duration::from_secs(60 * whole(set, "SCHEDULER_DAILY_QUEUE_MAX_WAIT_MINUTES", 15, 1..=1440)?),
            limit: whole(set, "SCHEDULER_DAILY_QUEUE_TENANT_LIMIT", 50, 1..=10_000)?,
            wake: Notify::new(),
        };
        let searches = whole(set, "SCHEDULER_SEARCH_BACKGROUND_LIMIT", 1, 1..=64)?;
        let processors = available_parallelism().map_or(1, usize::from);
        let grace = text("SCHEDULER_SHUTDOWN_GRACE", "30s");
        let grace = grace.strip_suffix('s').and_then(|seconds| seconds.parse().ok()).map(Duration::from_secs);
        Ok(Self {
            role,
            port: whole(set, "SERVER_PORT", 8000, 0..=u16::MAX)?,
            management_port: whole(set, "MANAGEMENT_PORT", 9000, 0..=u16::MAX)?,
            database,
            connections: whole(set, "SCHEDULER_DB_POOL_SIZE", 10, 2..=1000)?,
            metros: metros(&text("ROUTING_METRO_URLS", ""))?,
            routing_token,
            geocoder,
            searches,
            insertions: whole(set, "SCHEDULER_INSERTIONS_CONCURRENT_LIMIT", 4, 1..=64)?,
            bookings: whole(set, "SCHEDULER_BOOKING_CONCURRENT_LIMIT", 8, 1..=64)?,
            refinement: millis("SCHEDULER_BOOKING_REFINEMENT_MS", 2000, 0..=3000)?,
            storing: millis("SCHEDULER_BOOKING_PUBLISH_RESERVE_MS", 1000, 100..=4000)?,
            threads: whole(set, "SCHEDULER_SEARCH_THREADS", (processors / searches).max(1), 1..=64)?,
            queue,
            drain: millis("SCHEDULER_DAILY_QUEUE_DRAIN_MS", 25_000, 0..=600_000)?,
            grace: grace.ok_or("SCHEDULER_SHUTDOWN_GRACE must be a number of seconds such as 30s")?,
            retention: whole(set, "SCHEDULER_RETENTION_DAYS", 1, 1..=3650)?,
            structured,
            release: text("SCHEDULER_RELEASE", "dev"),
            revision: text("SCHEDULER_REVISION", "dev"),
        })
    }
}

fn whole<T>(set: impl Fn(&str) -> Option<String>, name: &str, default: T, range: RangeInclusive<T>) -> Result<T, String>
where
    T: FromStr + PartialOrd + std::fmt::Display,
{
    let Some(text) = set(name) else { return Ok(default) };
    text.parse()
        .ok()
        .filter(|number| range.contains(number))
        .ok_or_else(|| format!("{name} must be a whole number from {} to {} and is {text}", range.start(), range.end()))
}

/// The database that a JDBC URL names. Parameters are not known, so a URL that has some is refused.
fn postgres(url: &str) -> Option<Config> {
    let (server, database) = url.strip_prefix("jdbc:postgresql://")?.split_once('/')?;
    let (host, port) = server.split_once(':').unwrap_or((server, "5432"));
    if host.is_empty() || database.is_empty() || database.contains(['?', '/']) {
        return None;
    }
    let mut config = Config::new();
    config.host(host).port(port.parse().ok()?).dbname(database);
    Some(config)
}

/// Reads `metro=url,metro=url`. A metro whose routing service has replicas lists their URLs with `|` between them.
fn metros(text: &str) -> Result<BTreeMap<String, Vec<Base>>, String> {
    let mut metros = BTreeMap::new();
    for entry in text.split(',').filter(|_| !text.is_empty()) {
        let refuse = |what: &str| Err(format!("ROUTING_METRO_URLS {what}: {}", entry.trim()));
        let Some((metro, urls)) = entry.split_once('=') else { return refuse("has an entry that is not metro=url") };
        let metro = metro.trim();
        if metro.is_empty() || metro.contains(char::is_whitespace) {
            return refuse("has an entry without a metro ID");
        }
        let mut replicas = Vec::new();
        for url in urls.split('|') {
            match Base::parse(url.trim()) {
                None => return refuse("has an address that is not an http URL"),
                Some(replica) if replicas.contains(&replica) => return refuse("lists an address twice"),
                Some(replica) => replicas.push(replica),
            }
        }
        if metros.insert(metro.to_owned(), replicas).is_some() {
            return refuse("lists a metro twice");
        }
    }
    Ok(metros)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio_postgres::config::Host;

    /// Reads these settings, and the only one that has no default.
    fn read(set: &[(&str, &str)]) -> Result<Settings, String> {
        let set = set.iter().chain(&[("SCHEDULER_RETENTION_DAYS", "90")]);
        Settings::read(|name| set.clone().find(|(other, _)| *other == name).map(|(_, value)| (*value).to_owned()))
    }

    #[test]
    fn has_a_default_for_everything_but_the_metros() {
        let settings = read(&[("NOMINATIM_URL", "nothing"), ("SCHEDULER_DB_POOL_SIZE", " ")]).expect("defaults");
        assert_eq!((settings.role, settings.port, settings.connections), (Role::All, 8000, 10));
        assert_eq!((settings.searches, settings.insertions, settings.bookings), (1, 4, 8));
        assert_eq!((settings.refinement, settings.storing), (Duration::from_secs(2), Duration::from_secs(1)));
        assert_eq!(settings.threads, available_parallelism().map_or(1, usize::from));
        assert_eq!((settings.release.as_str(), settings.revision.as_str()), ("dev", "dev"));
        assert_eq!(settings.grace, Duration::from_secs(30));
        assert!(settings.metros.is_empty() && settings.geocoder.is_none() && settings.routing_token.is_none());
        assert_eq!(settings.database.get_ports(), [5433]);
        let Queue { workers, name, poll, longest_wait, limit, .. } = &settings.queue;
        assert_eq!((*workers, name.as_str(), *limit), (1, "scheduler", 50));
        assert_eq!((*poll, *longest_wait), (Duration::from_millis(500), Duration::from_secs(900)));
        assert_eq!((settings.management_port, settings.drain), (9000, Duration::from_secs(25)));
        assert_eq!((settings.retention, settings.structured), (90, false));
        let missing = Settings::read(|_| None).err();
        let what = "SCHEDULER_RETENTION_DAYS is required: how many days the store keeps requests and answers";
        assert_eq!(missing.as_deref(), Some(what));
    }

    #[test]
    fn reads_a_deployment() {
        let settings = read(&[
            ("SERVER_PORT", "18000"),
            ("JDBC_DATABASE_URL", "jdbc:postgresql://scheduler-db/scheduler"),
            ("DATABASE_USER", "scheduler"),
            ("DATABASE_PASSWORD", "secret"),
            ("ROUTING_METRO_URLS", "metro-omaha=http://a:8001/|http://b:8001, metro-paso-robles = http://c:8001"),
            ("ROUTING_AUTH_TOKEN", "0123456789012345678901234567890123456789"),
            ("GEOCODING_MODE", "NOMINATIM"),
            ("NOMINATIM_URL", "http://nominatim:8080"),
            ("SCHEDULER_SEARCH_BACKGROUND_LIMIT", "1000"),
        ]);
        assert_eq!(
            settings.err().as_deref(),
            Some("SCHEDULER_SEARCH_BACKGROUND_LIMIT must be a whole number from 1 to 64 and is 1000")
        );
        let settings = read(&[
            ("JDBC_DATABASE_URL", "jdbc:postgresql://scheduler-db/scheduler"),
            ("DATABASE_USER", "scheduler"),
            ("DATABASE_PASSWORD", "secret"),
            ("ROUTING_METRO_URLS", "metro-omaha=http://a:8001/|http://b:8001, metro-paso-robles = http://c:8001"),
            ("GEOCODING_MODE", "NOMINATIM"),
            ("NOMINATIM_URL", "http://nominatim:8080"),
            ("SCHEDULER_SEARCH_BACKGROUND_LIMIT", "2"),
            ("SCHEDULER_INSERTIONS_CONCURRENT_LIMIT", "6"),
            ("SCHEDULER_BOOKING_CONCURRENT_LIMIT", "5"),
            ("SCHEDULER_BOOKING_REFINEMENT_MS", "0"),
            ("SCHEDULER_BOOKING_PUBLISH_RESERVE_MS", "800"),
            ("SCHEDULER_SEARCH_THREADS", "3"),
            ("SCHEDULER_DAILY_QUEUE_WORKERS", "0"),
            ("HOSTNAME", "0123456789ab"),
            ("SCHEDULER_DAILY_QUEUE_POLL_MS", "250"),
            ("SCHEDULER_DAILY_QUEUE_MAX_WAIT_MINUTES", "30"),
            ("SCHEDULER_DAILY_QUEUE_TENANT_LIMIT", "7"),
            ("SCHEDULER_DAILY_QUEUE_DRAIN_MS", "1500"),
            ("SCHEDULER_RETENTION_DAYS", "400"),
            ("MANAGEMENT_PORT", "19000"),
            ("LOGGING_STRUCTURED_FORMAT_CONSOLE", "ecs"),
        ]);
        let settings = settings.expect("a deployment");
        assert_eq!(settings.database.get_hosts(), [Host::Tcp("scheduler-db".into())]);
        assert_eq!((settings.database.get_ports(), settings.database.get_dbname()), (&[5432][..], Some("scheduler")));
        assert_eq!(
            (settings.database.get_user(), settings.database.get_password()),
            (Some("scheduler"), Some(&b"secret"[..]))
        );
        let metros: Vec<(&str, String)> = settings
            .metros
            .iter()
            .map(|(metro, replicas)| {
                (metro.as_str(), replicas.iter().map(ToString::to_string).collect::<Vec<_>>().join(" "))
            })
            .collect();
        assert_eq!(
            metros,
            [("metro-omaha", "http://a:8001 http://b:8001".into()), ("metro-paso-robles", "http://c:8001".into())]
        );
        assert_eq!(settings.geocoder.map(|base| base.to_string()).as_deref(), Some("http://nominatim:8080"));
        assert_eq!((settings.searches, settings.insertions, settings.threads), (2, 6, 3));
        assert_eq!((settings.bookings, settings.refinement), (5, Duration::ZERO));
        assert_eq!(settings.storing, Duration::from_millis(800));
        let Queue { workers, name, poll, longest_wait, limit, .. } = &settings.queue;
        assert_eq!((*workers, name.as_str(), *limit), (0, "0123456789ab", 7));
        assert_eq!((*poll, *longest_wait), (Duration::from_millis(250), Duration::from_secs(1800)));
        assert_eq!((settings.management_port, settings.drain), (19_000, Duration::from_millis(1500)));
        assert_eq!((settings.retention, settings.structured), (400, true));
    }

    #[test]
    fn leaves_the_queue_to_others_as_a_booking_replica() {
        for (name, role, workers) in [("booking", Role::Booking, 0), (" Daily ", Role::Daily, 2), ("ALL", Role::All, 2)]
        {
            let settings = read(&[("SCHEDULER_ROLE", name), ("SCHEDULER_DAILY_QUEUE_WORKERS", "2")]).expect(name);
            assert_eq!((settings.role, settings.queue.workers), (role, workers));
        }
    }

    #[test]
    fn says_which_setting_is_wrong() {
        for (name, value, what) in [
            ("SCHEDULER_ROLE", "bookings", "must be booking, daily or all and is bookings"),
            ("SERVER_PORT", "70000", "must be a whole number from 0 to 65535 and is 70000"),
            ("SCHEDULER_DB_POOL_SIZE", "1", "must be a whole number from 2 to 1000 and is 1"),
            ("SCHEDULER_INSERTIONS_CONCURRENT_LIMIT", "0", "must be a whole number from 1 to 64 and is 0"),
            ("SCHEDULER_BOOKING_CONCURRENT_LIMIT", "0", "must be a whole number from 1 to 64 and is 0"),
            ("SCHEDULER_BOOKING_REFINEMENT_MS", "3001", "must be a whole number from 0 to 3000 and is 3001"),
            ("SCHEDULER_SEARCH_THREADS", "two", "must be a whole number from 1 to 64 and is two"),
            ("SCHEDULER_SHUTDOWN_GRACE", "30", "must be a number of seconds such as 30s"),
            ("SCHEDULER_DAILY_QUEUE_WORKERS", "9", "must be a whole number from 0 to 8 and is 9"),
            ("SCHEDULER_DAILY_QUEUE_POLL_MS", "0", "must be a whole number from 50 to 60000 and is 0"),
            ("SCHEDULER_DAILY_QUEUE_MAX_WAIT_MINUTES", "0", "must be a whole number from 1 to 1440 and is 0"),
            ("SCHEDULER_DAILY_QUEUE_TENANT_LIMIT", "0", "must be a whole number from 1 to 10000 and is 0"),
            ("SCHEDULER_DAILY_QUEUE_DRAIN_MS", "25s", "must be a whole number from 0 to 600000 and is 25s"),
            ("SCHEDULER_RETENTION_DAYS", "0", "must be a whole number from 1 to 3650 and is 0"),
            ("LOGGING_STRUCTURED_FORMAT_CONSOLE", "json", "must be ecs or not set and is json"),
            ("GEOCODING_MODE", "GOOGLE", "must be COORDINATES_REQUIRED or NOMINATIM and is GOOGLE"),
            ("ROUTING_AUTH_TOKEN", "short", "must have at least 32 characters and no spaces"),
            ("ROUTING_METRO_URLS", "omaha", "has an entry that is not metro=url: omaha"),
            ("ROUTING_METRO_URLS", "a=http://a,", "has an entry that is not metro=url: "),
            ("ROUTING_METRO_URLS", " =http://a", "has an entry without a metro ID: =http://a"),
            ("ROUTING_METRO_URLS", "a b=http://a", "has an entry without a metro ID: a b=http://a"),
            ("ROUTING_METRO_URLS", "a=https://a", "has an address that is not an http URL: a=https://a"),
            ("ROUTING_METRO_URLS", "a=http://a|http://a/", "lists an address twice: a=http://a|http://a/"),
            ("ROUTING_METRO_URLS", "a=http://a,a=http://b", "lists a metro twice: a=http://b"),
        ] {
            assert_eq!(read(&[(name, value)]).err(), Some(format!("{name} {what}")));
        }
        for url in ["postgresql://a/b", "jdbc:postgresql://a", "jdbc:postgresql:///b", "jdbc:postgresql://a:b/c"] {
            let what = "must be jdbc:postgresql://<host>:<port>/<database> and is";
            assert_eq!(read(&[("JDBC_DATABASE_URL", url)]).err(), Some(format!("JDBC_DATABASE_URL {what} {url}")));
        }
        assert!(read(&[("JDBC_DATABASE_URL", "jdbc:postgresql://a/b?sslmode=require")]).is_err());
        assert!(read(&[("GEOCODING_MODE", "NOMINATIM"), ("NOMINATIM_URL", "localhost:8082")]).is_err());
    }
}
