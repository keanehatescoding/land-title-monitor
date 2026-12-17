import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  connect: vi.fn(),
  query: vi.fn(),
  release: vi.fn(),
}));

vi.mock("@/db", () => ({ pool: { connect: db.connect } }));

import { GET } from "@/app/api/health/route";

describe("GET /api/health", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    db.connect.mockReset().mockResolvedValue({ query: db.query, release: db.release });
    db.query.mockReset();
    db.release.mockReset();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("returns 200 when the database answers", async () => {
    db.query.mockResolvedValue({});

    const response = await GET();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(db.release).toHaveBeenCalledTimes(1);
  });

  it("returns 503 when a database query fails", async () => {
    db.query.mockRejectedValue(new Error("connection lost"));

    const response = await GET();

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({ ok: false });
    expect(db.release).toHaveBeenCalledTimes(1);
  });

  it("returns 503 when the database does not answer before the deadline", async () => {
    db.query.mockImplementation(() => new Promise(() => {}));

    const pending = GET();
    await vi.advanceTimersByTimeAsync(5_000);
    const response = await pending;

    expect(response.status).toBe(503);
    // A timed-out query may still be running on the server, so the client is
    // discarded rather than returned to the pool.
    expect(db.release).toHaveBeenCalledWith(true);
  });

  it("returns 503 when no connection can be acquired", async () => {
    db.connect.mockRejectedValue(new Error("pool exhausted"));

    const response = await GET();

    expect(response.status).toBe(503);
    expect(db.release).not.toHaveBeenCalled();
  });
});
