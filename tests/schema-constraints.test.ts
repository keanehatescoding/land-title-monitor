import { readFileSync } from "node:fs";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { Pool, type PoolClient } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as schema from "../src/db/schema";

// Every invariant the database must enforce, by table. The registry search is
// paid per call and alerting compares hashes as strings, so these are not
// cosmetic: a bad value here means runaway searches or false fraud alerts.
const expected: Array<[PgTable, string[]]> = [
  [schema.parcels, ["parcels_monitor_interval_positive"]],
  [schema.titleSnapshots, ["title_snapshots_payload_sha256_hex"]],
  [schema.alerts, ["alerts_ack_consistent"]],
  [schema.verifications, ["verifications_fee_kes_nonnegative"]],
  [
    schema.subscriptions,
    ["subscriptions_monthly_price_kes_nonnegative", "subscriptions_parcels_included_nonnegative"],
  ],
];

describe("schema check constraints", () => {
  const journal = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as {
    entries: Array<{ tag: string }>;
  };
  const migrationsSql = journal.entries
    .map((e) => readFileSync(`drizzle/${e.tag}.sql`, "utf8"))
    .join("\n");

  it.each(expected.map(([table, names]) => [getTableConfig(table).name, table, names] as const))(
    "declares the constraints on %s",
    (_name, table, names) => {
      const declared = getTableConfig(table).checks.map((c) => c.name);
      expect(declared).toEqual(expect.arrayContaining(names));
    },
  );

  it.each(expected.flatMap(([, names]) => names))(
    "ships %s in a checked-in migration",
    (name) => {
      expect(migrationsSql).toContain(`ADD CONSTRAINT "${name}" CHECK`);
    },
  );
});

// Runs only against a disposable database: TEST_DATABASE_URL must point at an
// empty Postgres (CI provides one). Each case runs in a rolled-back transaction.
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("schema check constraints (Postgres)", () => {
  let pool: Pool;
  let client: PoolClient;
  let userId: string;
  let parcelId: string;

  beforeAll(async () => {
    pool = new Pool({ connectionString: testDatabaseUrl, max: 1 });
    await migrate(drizzle({ client: pool }), { migrationsFolder: "./drizzle" });
  });

  afterAll(async () => {
    await pool?.end();
  });

  beforeEach(async () => {
    client = await pool.connect();
    await client.query("BEGIN");
    ({
      rows: [{ id: userId }],
    } = await client.query(
      "INSERT INTO users (email, name, password_hash) VALUES ('c@example.test', 'C', 'x') RETURNING id",
    ));
    ({
      rows: [{ id: parcelId }],
    } = await client.query(
      "INSERT INTO parcels (owner_id, title_number, county, registry, label) VALUES ($1, 'T/1', 'Nairobi', 'Nairobi', 'P') RETURNING id",
      [userId],
    ));
  });

  afterEach(async () => {
    await client.query("ROLLBACK");
    client.release();
  });

  async function rejects(sql: string, params: unknown[], constraint: string) {
    await client.query("SAVEPOINT s");
    await expect(client.query(sql, params)).rejects.toMatchObject({ constraint });
    await client.query("ROLLBACK TO SAVEPOINT s");
  }

  it("rejects a zero or negative monitoring interval but allows null (paused)", async () => {
    for (const days of [0, -7]) {
      await rejects(
        "UPDATE parcels SET monitor_interval_days = $1 WHERE id = $2",
        [days, parcelId],
        "parcels_monitor_interval_positive",
      );
    }
    await client.query("UPDATE parcels SET monitor_interval_days = NULL WHERE id = $1", [parcelId]);
    await client.query("UPDATE parcels SET monitor_interval_days = 1 WHERE id = $1", [parcelId]);
  });

  it("only accepts a lowercase hex SHA-256 for snapshot payloads", async () => {
    const insert =
      "INSERT INTO title_snapshots (parcel_id, payload, payload_sha256) VALUES ($1, '{}', $2)";
    const lower = "44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a";
    for (const hash of [lower.toUpperCase(), lower.slice(1), `sha256:${lower}`, ""]) {
      await rejects(insert, [parcelId, hash], "title_snapshots_payload_sha256_hex");
    }
    await client.query(insert, [parcelId, lower]);
  });

  it("rejects an acknowledger on an unacknowledged alert", async () => {
    const insert =
      "INSERT INTO alerts (parcel_id, kind, severity, summary, acknowledged_at, acknowledged_by) VALUES ($1, 'ownership_change', 'critical', 's', $2, $3)";
    await rejects(insert, [parcelId, null, userId], "alerts_ack_consistent");
    await client.query(insert, [parcelId, new Date(), userId]);
    // The acknowledging user may later be deleted (ON DELETE SET NULL).
    await client.query(insert, [parcelId, new Date(), null]);
    await client.query(insert, [parcelId, null, null]);
  });

  it("rejects negative fees, prices and parcel allowances", async () => {
    await rejects(
      "INSERT INTO verifications (requester_id, title_number, county, fee_kes) VALUES ($1, 'T/1', 'Nairobi', -1)",
      [userId],
      "verifications_fee_kes_nonnegative",
    );
    const sub =
      "INSERT INTO subscriptions (user_id, monthly_price_kes, parcels_included, access_until) VALUES ($1, $2, $3, now())";
    await rejects(sub, [userId, -1, 1], "subscriptions_monthly_price_kes_nonnegative");
    await rejects(sub, [userId, 0, -1], "subscriptions_parcels_included_nonnegative");
    await client.query(sub, [userId, 0, 0]);
  });
});
