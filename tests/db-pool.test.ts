import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A minimal stand-in for `pg`'s Pool. Extending the real EventEmitter
// preserves the crash semantics that matter here: emitting "error" with no
// listener throws, exactly as pg-pool does when an idle client dies.
vi.mock("pg", async () => {
  const { EventEmitter } = await import("node:events");

  class MockPool extends EventEmitter {
    constructor(
      public options?: unknown,
    ) {
      super();
    }
  }

  return { Pool: MockPool };
});

vi.mock("drizzle-orm/node-postgres", () => ({ drizzle: () => ({}) }));

const globalForDb = globalThis as unknown as { pool?: unknown };

async function importDb() {
  vi.resetModules();
  return import("../src/db/index");
}

describe("database pool", () => {
  beforeEach(() => {
    delete globalForDb.pool;
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete globalForDb.pool;
  });

  it("survives an idle client error instead of crashing the process", async () => {
    const { pool } = await importDb();

    // pg-pool emits "error" on the pool when an idle client disconnects
    // (e.g. Postgres restarts). With no listener, EventEmitter throws and
    // takes the server down with it.
    expect(() =>
      pool.emit("error", new Error("idle client disconnected")),
    ).not.toThrow();
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("idle"),
      expect.any(Error),
    );
  });

  it("reuses the pooled connection on re-import without stacking handlers", async () => {
    const first = await importDb();
    const second = await importDb();

    expect(second.pool).toBe(first.pool);
    expect(second.pool.listenerCount("error")).toBe(1);
  });
});
