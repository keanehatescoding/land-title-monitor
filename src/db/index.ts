import { drizzle } from "drizzle-orm/node-postgres";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { Pool } from "pg";
import * as schema from "./schema";

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

const globalForDb = globalThis as unknown as { pool?: Pool };

function getPool(): Pool {
  if (!globalForDb.pool) {
    globalForDb.pool = new Pool({
        connectionString: process.env.DATABASE_URL,
        max: 10,
        // A database that accepts TCP but stalls in startup/auth would otherwise
        // hold a pool slot forever; repeated health probes can then exhaust it.
        connectionTimeoutMillis: 5_000,
      });
    // pg-pool re-emits errors from idle clients (e.g. Postgres restarts or
    // drops a pooled connection) as an "error" event on the pool. Pool is an
    // EventEmitter, so without a listener that event throws and crashes the
    // process. The pool has already discarded the broken client by then, so
    // logging is enough: the next checkout creates a replacement.
    globalForDb.pool.on("error", (err) => {
      console.error("Unexpected error on idle database client; it was discarded:", err);
    });
  }
  return globalForDb.pool;
}

export const pool = getPool();
export const pgDb = drizzle({ client: pool, schema });
export const db: Db = pgDb;
export { schema };
