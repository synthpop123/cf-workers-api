import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DUE_BY } from "../src/health";
import { store } from "../src/lib/snapshot";
import { TRIGGERS } from "../src/schedule";
import { SERVICES } from "../src/services";
import { switchSite } from "../src/services/switch/site";
import { call } from "./helpers";

const seed = (day: string) =>
  Promise.all(
    SERVICES.map(({ site }) =>
      store(env, site, JSON.stringify({ schemaVersion: site.version }), day)
    )
  );

/** A finished run of the Switch sync, as `runSync` records it. */
const syncRun = (status: "ok" | "error", at: string) =>
  env.SWITCH_DB.prepare(
    `INSERT INTO sync_runs (id, started_at, finished_at, status) VALUES (?, ?, ?, ?)`
  )
    .bind(crypto.randomUUID(), Date.parse(at), Date.parse(at), status)
    .run();

/** A WHOOP connection whose newest records were read at `at`. */
const whoopPolled = (at: string) =>
  env.WHOOP_DB.prepare(
    `INSERT OR REPLACE INTO connection
       (id, user_id, access_token, refresh_token, expires_at, connected_at, polled_at, raw)
     VALUES (1, 456, 'a', 'r', 0, 0, ?, '{}')`
  )
    .bind(Date.parse(at))
    .run();

beforeEach(async () => {
  await env.SWITCH_DB.prepare(`DELETE FROM sync_runs`).run();
  await Promise.all(SERVICES.map(({ site }) => env.CACHE.delete(site.key)));
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => vi.useRealTimers());

describe("GET /health", () => {
  it("is ok while every scheduled view is of today", async () => {
    vi.setSystemTime(new Date("2026-09-06T05:00:00Z")); // 13:00 in Shanghai
    await seed("2026-09-06");
    await whoopPolled("2026-09-06T04:40:00Z");
    await syncRun("ok", "2026-09-06T01:00:00Z");
    const response = await call("/health");
    expect(response.status).toBe(200);
    const body = await response.json<{ ok: boolean; views: Record<string, unknown> }>();
    expect(body.ok).toBe(true);
    expect(body.views.music).toEqual({
      day: "2026-09-06",
      changedAt: "2026-09-06T05:00:00.000Z",
      overdue: false,
    });
  });

  it("is 503 once a scheduled view is a day behind past its first run", async () => {
    vi.setSystemTime(new Date("2026-09-06T05:00:00Z"));
    await seed("2026-09-06");
    await store(env, SERVICES[1].site, "{}", "2026-09-05"); // switch
    const response = await call("/health");
    expect(response.status).toBe(503);
    const body = await response.json<{ views: Record<string, { overdue: boolean }> }>();
    expect(body.views.switch.overdue).toBe(true);
    expect(body.views.music.overdue).toBe(false);
  });

  // The upstream fails, and a visitor's read past midnight recomposes the
  // view from yesterday's rows: a fresh snapshot of data that is not.
  it("is not talked out of a failed sync by a read", async () => {
    vi.setSystemTime(new Date("2026-09-06T05:00:00Z"));
    await seed("2026-09-06");
    await whoopPolled("2026-09-06T04:40:00Z");
    await syncRun("ok", "2026-09-05T01:00:00Z");
    await syncRun("error", "2026-09-06T01:00:00Z");
    await store(env, switchSite, "{}", "2026-09-05");
    const health = async () => {
      const response = await call("/health");
      const body = await response.json<{
        views: Record<string, { day: string; syncedAt?: string; overdue: boolean }>;
      }>();
      return { status: response.status, view: body.views.switch };
    };
    expect(await health()).toMatchObject({ status: 503, view: { overdue: true } });

    expect((await call("/switch/site")).status).toBe(200);
    const after = await health();
    expect(after.view.day).toBe("2026-09-06"); // the read did recompose it
    expect(after).toMatchObject({
      status: 503,
      view: { overdue: true, syncedAt: "2026-09-05T01:00:00.000Z" },
    });

    await syncRun("ok", "2026-09-06T04:00:00Z"); // synced again by hand
    expect(await health()).toMatchObject({ status: 200, view: { overdue: false } });
  });

  it("gives each view until its first run of the day, and tokens for good", async () => {
    vi.setSystemTime(new Date("2026-09-05T16:10:00Z")); // 00:10 on the 6th
    await seed("2026-09-05");
    expect((await call("/health")).status).toBe(200);

    vi.setSystemTime(new Date("2026-09-05T17:00:00Z")); // 01:00: the heartbeat is past
    const body = await (await call("/health")).json<{
      views: Record<string, { overdue: boolean }>;
    }>();
    expect(body.views.music.overdue).toBe(true);
    expect(body.views.switch.overdue).toBe(false); // its sync is at 09:00
    expect(body.views.tokens.overdue).toBe(false); // written by submissions
  });

  it("covers every service but tokens, which no schedule writes", () => {
    const scheduled = SERVICES.map(({ name }) => name).filter((name) => name !== "tokens");
    expect(Object.keys(DUE_BY).sort()).toEqual([...scheduled].sort());
    expect(TRIGGERS.size).toBe(2);
  });
});
