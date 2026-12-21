import { Client } from "pg";
import { portalConnection } from "./portalDatabase";
import { LiveHub, listenedSchema, realTimers, type ListenConnection } from "./liveChangesCore";

declare global { var waterflexLiveHub: LiveHub | undefined; }

/** A new pg connection to the portal database, as the hub uses it. LISTEN is database-wide, so no search path is set. */
function listenConnection(connectionString: string): ListenConnection {
  const client = new Client({ connectionString });
  return {
    connect: () => client.connect(),
    query: sql => client.query(sql),
    onNotification: listener => { client.on("notification", listener); },
    onError: listener => { client.on("error", listener); },
    onEnd: listener => { client.on("end", listener); },
    end: () => client.end(),
  };
}

/**
 * The server process's one listener for database change hints (see lib/liveChangesCore.ts). It is kept on globalThis,
 * as lib/prisma.ts keeps its client, so a development reload does not open another connection. It holds one database
 * connection while any page has listened since the process started.
 */
export function liveHub(): LiveHub {
  if (globalThis.waterflexLiveHub !== undefined) return globalThis.waterflexLiveHub;
  const url = process.env.DATABASE_URL;
  if (url === undefined || url === "") throw new Error("DATABASE_URL is not set. The portal database has no default; set it to the portal's PostgreSQL URL.");
  const connection = portalConnection(url);
  const hub = new LiveHub(() => listenConnection(connection.connectionString), listenedSchema(connection.schema), realTimers);
  globalThis.waterflexLiveHub = hub;
  return hub;
}
