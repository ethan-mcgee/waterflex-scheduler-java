//! Connections to the database that keep their statements.

use deadpool_postgres::{GenericClient, Object};
use tokio_postgres::types::ToSql;
use tokio_postgres::{Error, Row};

/// A connection or a transaction on it. It prepares a statement only the first time that it meets it, and from then on
/// the statement takes one trip to the database instead of two. It keeps all of them, so they have to be few: a value
/// belongs into the parameters and never into the text.
pub(super) struct Prepared<C>(C);

pub(super) type Connection = Prepared<Object>;
pub(super) type Transaction<'a> = Prepared<deadpool_postgres::Transaction<'a>>;

type Values<'a> = &'a [&'a (dyn ToSql + Sync)];

impl<C: GenericClient> Prepared<C> {
    pub(super) async fn execute(&self, statement: &str, values: Values<'_>) -> Result<u64, Error> {
        self.0.execute(&self.0.prepare_cached(statement).await?, values).await
    }

    pub(super) async fn query(&self, statement: &str, values: Values<'_>) -> Result<Vec<Row>, Error> {
        self.0.query(&self.0.prepare_cached(statement).await?, values).await
    }

    pub(super) async fn query_one(&self, statement: &str, values: Values<'_>) -> Result<Row, Error> {
        self.0.query_one(&self.0.prepare_cached(statement).await?, values).await
    }

    pub(super) async fn query_opt(&self, statement: &str, values: Values<'_>) -> Result<Option<Row>, Error> {
        self.0.query_opt(&self.0.prepare_cached(statement).await?, values).await
    }
}

impl From<Object> for Connection {
    fn from(object: Object) -> Self {
        Self(object)
    }
}

impl Connection {
    /// Begins a transaction, which is undone unless it is committed.
    pub(super) async fn transaction(&mut self) -> Result<Transaction<'_>, Error> {
        Ok(Prepared(self.0.transaction().await?))
    }
}

impl Transaction<'_> {
    pub(super) async fn commit(self) -> Result<(), Error> {
        self.0.commit().await
    }
}
