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
    expect(db.query).toHaveBeenNthCalledWith(1, "SET statement_timeout = 5000");
    expect(db.query).toHaveBeenNthCalledWith(2, "select 1");
    expect(db.query).toHaveBeenNthCalledWith(3, "RESET statement_timeout");
    expect(db.release).toHaveBeenCalledTimes(1);
    expect(db.release).toHaveBeenCalledWith();
  });

  it("returns 503 when a database query fails", async () => {
    db.query.mockRejectedValue(new Error("connection lost"));

    const response = await GET();

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({ ok: false });
    // The failed client may have an in-flight or broken session.
    expect(db.release).toHaveBeenCalledWith(true);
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

  it("returns 503 and discards a late client when connection acquisition hangs past the deadline", async () => {
    let resolveConnect!: (client: { query: typeof db.query; release: typeof db.release }) => void;
    db.connect.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveConnect = resolve;
        }),
    );

    const pending = GET();
    await vi.advanceTimersByTimeAsync(5_000);
    const response = await pending;

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({ ok: false });
    expect(db.release).not.toHaveBeenCalled();

    // The pool eventually hands over a client after we've already given up.
    resolveConnect({ query: db.query, release: db.release });
    await Promise.resolve();
    await Promise.resolve();

    expect(db.release).toHaveBeenCalledWith(true);
  });

  it("discards the client when resetting the session timeout fails", async () => {
    db.query
      .mockResolvedValueOnce({}) // SET statement_timeout
      .mockResolvedValueOnce({}) // select 1
      .mockRejectedValueOnce(new Error("reset failed")); // RESET statement_timeout

    const response = await GET();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(db.release).toHaveBeenCalledWith(true);
  });

  it("discards the client when resetting the session timeout hangs", async () => {
    db.query
      .mockResolvedValueOnce({}) // SET statement_timeout
      .mockResolvedValueOnce({}) // select 1
      .mockImplementationOnce(() => new Promise(() => {})); // RESET statement_timeout

    const pending = GET();
    await vi.advanceTimersByTimeAsync(1_000);
    const response = await pending;

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(db.release).toHaveBeenCalledWith(true);
  });

  it("caps RESET to the remaining healthcheck budget", async () => {
    db.connect.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 4_500));
      return { query: db.query, release: db.release };
    });
    db.query
      .mockResolvedValueOnce({}) // SET statement_timeout
      .mockResolvedValueOnce({}) // select 1
      .mockImplementationOnce(() => new Promise(() => {})); // RESET statement_timeout hangs

    const pending = GET();
    await vi.advanceTimersByTimeAsync(4_500);
    // 5000ms budget - 4500ms elapsed - 250ms headroom = 250ms left for RESET.
    await vi.advanceTimersByTimeAsync(250);
    const response = await pending;

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(db.release).toHaveBeenCalledWith(true);
  });

  it("discards the client immediately when no reset budget remains", async () => {
    db.connect.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 4_800));
      return { query: db.query, release: db.release };
    });
    db.query
      .mockResolvedValueOnce({}) // SET statement_timeout
      .mockResolvedValueOnce({}); // select 1

    const pending = GET();
    await vi.advanceTimersByTimeAsync(4_800);
    const response = await pending;

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(db.query).toHaveBeenCalledTimes(2);
    expect(db.query).not.toHaveBeenCalledWith("RESET statement_timeout");
    expect(db.release).toHaveBeenCalledWith(true);
  });
});
