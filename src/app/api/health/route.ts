import type { PoolClient } from "pg";
import { pool } from "@/db";

// The platform's health check (`.railway/railway.ts` -> healthcheck) calls this.
// It asks Postgres as well, so a bad or unreachable DATABASE_URL fails the
// deploy rather than going live and then 500ing on every request.
export const dynamic = "force-dynamic";

const DEADLINE_MS = 5_000;
// The RESET runs after the probe has already answered the health question, and
// the Docker HEALTHCHECK has a 5s overall timeout. Keep this short so a hung
// RESET can't push an otherwise-healthy response past that budget.
const RESET_DEADLINE_MS = 1_000;
// Leave room to return the HTTP response before Docker's 5s healthcheck timeout.
const RESPONSE_HEADROOM_MS = 250;

// statement_timeout bounds server-side execution, but the client can still
// wait forever for response packets. Bound each await independently.
function withDeadline<T>(promise: Promise<T>, ms = DEADLINE_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("health probe timed out")), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export async function GET() {
  const startedAt = performance.now();
  let client: PoolClient | undefined;
  let healthy = false;
  try {
    const connectPromise = pool.connect();
    try {
      client = await withDeadline(connectPromise);
    } catch (err) {
      // A queued pool checkout has no timeout of its own. If our deadline wins,
      // discard the client if it arrives later so it doesn't leak a pool slot.
      void connectPromise.then((lateClient) => lateClient.release(true)).catch(() => {});
      throw err;
    }
    // connectionTimeoutMillis covers connection setup; the statement timeout
    // covers execution on this checked-out session.
    await withDeadline(client.query("SET statement_timeout = 5000"));
    await withDeadline(client.query("select 1"));
    healthy = true;
    return Response.json({ ok: true });
  } catch (err) {
    // Log the cause but keep the response minimal: the platform only needs to
    // know whether the database answered.
    console.error("Health check failed: the database didn't answer", err);
    return Response.json({ ok: false }, { status: 503 });
  } finally {
    if (client) {
      if (healthy) {
        // Clear the session timeout before returning the connection to the pool.
        // Cap RESET to the remaining healthcheck budget so a slow connect/probe
        // cannot push an otherwise-healthy response past Docker's 5s timeout.
        const remainingMs = DEADLINE_MS - (performance.now() - startedAt) - RESPONSE_HEADROOM_MS;
        const resetDeadlineMs = Math.min(RESET_DEADLINE_MS, remainingMs);
        if (resetDeadlineMs <= 0) {
          client.release(true);
        } else {
          try {
            await withDeadline(client.query("RESET statement_timeout"), resetDeadlineMs);
            client.release();
          } catch {
            client.release(true);
          }
        }
      } else {
        // A timed-out query may still be in flight on the server. Discard this
        // client rather than returning a possibly-stalled session to the pool.
        client.release(true);
      }
    }
  }
}
