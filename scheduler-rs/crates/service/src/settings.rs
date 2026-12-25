//! What the scheduler is started with. The variables have the names that the Java scheduler gives them, so both run from
//! one deployment file.

use crate::http::Base;
use std::collections::BTreeMap;
use std::ops::RangeInclusive;
use std::str::FromStr;
use std::thread::available_parallelism;
use std::time::Duration;
use tokio_postgres::Config;

/// The settings.
#[derive(Clone)]
pub struct Settings {
    /// `SERVER_PORT`: where the API listens.
    pub port: u16,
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
    /// `SCHEDULER_SEARCH_THREADS`: how many threads each of them has. By default they share the processors.
    pub threads: usize,
    /// `SCHEDULER_SHUTDOWN_GRACE`: how long calls in progress may go on once the scheduler is told to stop.
    pub grace: Duration,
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
        let role = text("SCHEDULER_ROLE", "daily");
        if role != "daily" {
            return Err(format!("SCHEDULER_ROLE must be daily, the only role this scheduler has, and is {role}"));
        }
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
        let searches = whole(set, "SCHEDULER_SEARCH_BACKGROUND_LIMIT", 1, 1..=64)?;
        let processors = available_parallelism().map_or(1, usize::from);
        let grace = text("SCHEDULER_SHUTDOWN_GRACE", "30s");
        let grace = grace.strip_suffix('s').and_then(|seconds| seconds.parse().ok()).map(Duration::from_secs);
        Ok(Self {
            port: whole(set, "SERVER_PORT", 8000, 0..=u16::MAX)?,
            database,
            connections: whole(set, "SCHEDULER_DB_POOL_SIZE", 10, 2..=1000)?,
            metros: metros(&text("ROUTING_METRO_URLS", ""))?,
            routing_token,
            geocoder,
            searches,
            threads: whole(set, "SCHEDULER_SEARCH_THREADS", (processors / searches).max(1), 1..=64)?,
            grace: grace.ok_or("SCHEDULER_SHUTDOWN_GRACE must be a number of seconds such as 30s")?,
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

    fn read(set: &[(&str, &str)]) -> Result<Settings, String> {
        Settings::read(|name| set.iter().find(|(other, _)| *other == name).map(|(_, value)| (*value).to_owned()))
    }

    #[test]
    fn has_a_default_for_everything_but_the_metros() {
        let settings = read(&[("NOMINATIM_URL", "nothing"), ("SCHEDULER_DB_POOL_SIZE", " ")]).expect("defaults");
        assert_eq!((settings.port, settings.connections, settings.searches), (8000, 10, 1));
        assert_eq!(settings.threads, available_parallelism().map_or(1, usize::from));
        assert_eq!((settings.release.as_str(), settings.revision.as_str()), ("dev", "dev"));
        assert_eq!(settings.grace, Duration::from_secs(30));
        assert!(settings.metros.is_empty() && settings.geocoder.is_none() && settings.routing_token.is_none());
        assert_eq!(settings.database.get_ports(), [5433]);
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
            ("SCHEDULER_SEARCH_THREADS", "3"),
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
        assert_eq!((settings.searches, settings.threads), (2, 3));
    }

    #[test]
    fn says_which_setting_is_wrong() {
        for (name, value, what) in [
            ("SCHEDULER_ROLE", "booking", "must be daily, the only role this scheduler has, and is booking"),
            ("SERVER_PORT", "70000", "must be a whole number from 0 to 65535 and is 70000"),
            ("SCHEDULER_DB_POOL_SIZE", "1", "must be a whole number from 2 to 1000 and is 1"),
            ("SCHEDULER_SEARCH_THREADS", "two", "must be a whole number from 1 to 64 and is two"),
            ("SCHEDULER_SHUTDOWN_GRACE", "30", "must be a number of seconds such as 30s"),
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
