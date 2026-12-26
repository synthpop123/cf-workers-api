import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { syncWhoop } from "../../src/services/whoop";
import type { Site } from "../../src/services/whoop/site";
import { call, captureErrors } from "../helpers";
import {
  clearWhoop,
  cycle,
  KEY,
  mockWhoop,
  recovery,
  sleep,
  type Upstream,
  upstream,
  workout,
} from "./fixtures";

let whoop: Upstream;

/** 2026-12-26, 10:00 in Shanghai. */
const NOW = new Date("2026-12-26T02:00:00Z");
const later = (minutes: number) => vi.setSystemTime(new Date(Date.now() + minutes * 60_000));

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  await clearWhoop();
  whoop = upstream();
  mockWhoop(whoop);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function newState(): Promise<string> {
  const { url } = await (await call("/whoop/connect", { method: "POST", headers: KEY })).json<{
    url: string;
  }>();
  return new URL(url).searchParams.get("state")!;
}

async function connect(): Promise<Response> {
  return call(`/whoop/callback?code=good-code&state=${await newState()}`);
}

/** Connected, with everything WHOOP has already read. */
async function connected(): Promise<void> {
  expect((await connect()).status).toBe(200);
  await syncWhoop(env);
  whoop.requests.length = 0;
}

async function send(event: object, secret = "test-whoop-secret"): Promise<Response> {
  const body = JSON.stringify(event);
  const timestamp = String(Date.now());
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(timestamp + body));
  return call("/whoop/webhook", {
    method: "POST",
    body,
    headers: {
      "X-WHOOP-Signature": btoa(String.fromCharCode(...new Uint8Array(mac))),
      "X-WHOOP-Signature-Timestamp": timestamp,
    },
  });
}

const ids = async (table: string, key = "id") =>
  (await env.WHOOP_DB.prepare(`SELECT ${key} AS id FROM ${table} ORDER BY 1`).all()).results.map(
    ({ id }) => id
  );
const count = async (table: string) => (await ids(table, "rowid")).length;

describe("connecting", () => {
  it("hands out an authorization link only for the key", async () => {
    expect((await call("/whoop/connect", { method: "POST" })).status).toBe(401);
    const response = await call("/whoop/connect", { method: "POST", headers: KEY });
    const url = new URL((await response.json<{ url: string }>()).url);
    expect(url.searchParams.get("state")).toMatch(/^[\w-]{8}$/);
    expect(url.searchParams.get("redirect_uri")).toBe("https://api.lkwplus.com/whoop/callback");
    expect(url.searchParams.get("scope")?.split(" ")).toContain("offline");
  });

  it("takes each state once, and not after it expired", async () => {
    const state = await newState();
    expect((await call(`/whoop/callback?code=good-code&state=${state}`)).status).toBe(200);
    expect((await call(`/whoop/callback?code=good-code&state=${state}`)).status).toBe(400);
    expect((await call("/whoop/callback?code=good-code&state=forged12")).status).toBe(400);
    const stale = await newState();
    later(11);
    expect((await call(`/whoop/callback?code=good-code&state=${stale}`)).status).toBe(400);
    expect(whoop.issued).toBe(1);
  });

  it("reports a refusal without asking for tokens", async () => {
    const response = await call(`/whoop/callback?error=access_denied&state=${await newState()}`);
    expect(response.status).toBe(400);
    expect(whoop.requests).toEqual([]);
  });

  it("refuses any account but the first", async () => {
    await connect();
    whoop.userId = 999;
    expect((await connect()).status).toBe(403);
    expect(
      await env.WHOOP_DB.prepare("SELECT user_id, access_token FROM connection").first()
    ).toEqual({ user_id: 456, access_token: "access-1" });
  });
});

describe("sync", () => {
  it("does nothing until an account is connected", async () => {
    await syncWhoop(env);
    expect(whoop.requests).toEqual([]);
  });

  it("stores every record whole, with the profile and body measurements", async () => {
    await connected();
    expect(await ids("cycles")).toEqual([1, 2]);
    expect(await ids("recoveries", "cycle_id")).toEqual([1, 2]);
    expect(await ids("sleeps")).toEqual(["nap-1", "sleep-1", "sleep-2"]);
    expect(await ids("workouts")).toEqual(["run-1"]);
    const stored = await env.WHOOP_DB.prepare("SELECT raw FROM sleeps WHERE id = 'sleep-1'").first<{
      raw: string;
    }>();
    expect(JSON.parse(stored!.raw)).toEqual(whoop.sleeps[2]);
    expect(await count("body_measurements")).toBe(1);
  });

  it("reads a long history over several runs, never past its request budget", async () => {
    whoop.pageSize = 2;
    const day = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();
    whoop.cycles = Array.from({ length: 30 }, (_, n) => cycle(100 - n, day(n), day(n - 1)));
    await connect();
    let runs = 0;
    while ((await count("backfill")) > 0 && runs < 10) {
      whoop.requests.length = 0;
      await syncWhoop(env);
      expect(whoop.requests.length).toBeLessThanOrEqual(10);
      runs += 1;
    }
    expect(runs).toBeGreaterThan(1);
    expect(await count("cycles")).toBe(30);
    expect(await count("sleeps")).toBe(3);
  });

  it("starts a history over when WHOOP no longer takes its page token", async () => {
    await connect();
    await env.WHOOP_DB.prepare("DELETE FROM backfill WHERE collection <> 'sleeps'").run();
    await env.WHOOP_DB.prepare("UPDATE backfill SET next_token = 'stale'").run();
    await env.WHOOP_DB.prepare("UPDATE connection SET polled_at = ?").bind(Date.now()).run();
    whoop.failing.set("/v2/activity/sleep", 400);
    await expect(syncWhoop(env)).rejects.toThrow("answered 400");
    whoop.failing.clear();
    await syncWhoop(env);
    expect(await count("sleeps")).toBe(3);
    expect(await count("backfill")).toBe(0);
  });

  it("asks WHOOP again only after half an hour, and picks up what moved", async () => {
    await connected();
    later(25);
    await syncWhoop(env);
    expect(whoop.requests).toEqual([]);
    whoop.cycles[0] = cycle(2, "2026-12-25T15:30:00.000Z", null, 9.9);
    later(5);
    await syncWhoop(env);
    expect(whoop.requests).toHaveLength(4);
    const site = await env.CACHE.get<Site>("whoop:site", "json");
    expect(site?.days.at(-1)?.strain).toBe(9.9);
    const { raw } = (await env.WHOOP_DB.prepare("SELECT raw FROM cycles WHERE id = 2").first<{
      raw: string;
    }>())!;
    expect(JSON.parse(raw).score.strain).toBe(9.9);
  });

  it("drops a recent record WHOOP no longer lists, and keeps older ones", async () => {
    await connected();
    whoop.cycles = [cycle(2, "2026-12-24T17:30:00.000Z", null)];
    later(30);
    await syncWhoop(env);
    expect(await ids("cycles")).toEqual([1, 2]); // 1 began before the page does
    whoop.cycles = [cycle(3, "2026-12-24T16:00:00.000Z", null)];
    later(30);
    await syncWhoop(env);
    expect(await ids("cycles")).toEqual([3]);
  });

  it("keeps everything when WHOOP answers with nothing or with another shape", async () => {
    await connected();
    whoop.cycles = [];
    later(30);
    await syncWhoop(env);
    expect(await ids("cycles")).toEqual([1, 2]);
    whoop.cycles = [{ identifier: 1 }];
    later(30);
    await expect(syncWhoop(env)).rejects.toThrow("none of 1 rows");
    expect(await ids("cycles")).toEqual([1, 2]);
  });

  it("records body measurements on the days they change", async () => {
    await connected();
    later(24 * 60);
    await syncWhoop(env);
    whoop.weight = 69;
    later(24 * 60);
    await syncWhoop(env);
    expect(await ids("body_measurements", "day")).toEqual(["2026-12-26", "2026-12-28"]);
  });
});

describe("tokens", () => {
  it("are refreshed near their end, each refresh token used once", async () => {
    await connected();
    for (let hour = 1; hour <= 3; hour++) {
      later(60);
      await syncWhoop(env);
      expect(whoop.issued).toBe(1 + hour);
    }
  });

  it("are not spent twice by syncs that overlap", async () => {
    await connected();
    later(60);
    await Promise.all([syncWhoop(env), syncWhoop(env)]);
    expect(whoop.issued).toBe(2);
    expect(whoop.requests.filter((request) => request.includes("token"))).toHaveLength(1);
  });

  it("survive a run that fails after refreshing them", async () => {
    await connected();
    later(60);
    whoop.failing.set("/v2/cycle", 500);
    await expect(syncWhoop(env)).rejects.toThrow("answered 500");
    whoop.failing.clear();
    later(5);
    await syncWhoop(env);
    expect(whoop.issued).toBe(2);
  });
});

describe("webhook", () => {
  it("refuses what WHOOP did not sign", async () => {
    await connected();
    const event = { user_id: 456, id: "sleep-1", type: "sleep.deleted" };
    expect((await send(event, "another-secret")).status).toBe(401);
    expect((await call("/whoop/webhook", { method: "POST", body: "{}" })).status).toBe(401);
    expect(await count("events")).toBe(0);
  });

  it("accepts and forgets another member's events and unknown ones", async () => {
    await connected();
    expect((await send({ user_id: 1, id: "x", type: "sleep.updated" })).status).toBe(204);
    expect((await send({ user_id: 456, id: "x", type: "steps.updated" })).status).toBe(204);
    expect(await count("events")).toBe(0);
  });

  it("brings a new record in with the next heartbeat", async () => {
    await connected();
    whoop.workouts.unshift(
      workout("run-2", "2026-12-26T01:00:00.000Z", "2026-12-26T01:30:00.000Z")
    );
    await send({ user_id: 456, id: "run-2", type: "workout.updated" });
    await send({ user_id: 456, id: "run-2", type: "workout.updated" });
    expect(await count("events")).toBe(1);
    later(5);
    await syncWhoop(env);
    expect(await ids("workouts")).toEqual(["run-1", "run-2"]);
    expect(whoop.requests).toHaveLength(4); // the newest page had it
    expect(await count("events")).toBe(0);
  });

  it("fetches an edited record too old for the newest page", async () => {
    await connected();
    whoop.pageSize = 1;
    whoop.recoveries[1] = recovery(1, "sleep-1", 55);
    whoop.sleeps[2] = sleep("sleep-1", 1, "2026-12-24T17:00:00.000Z", "2026-12-25T02:00:00.000Z");
    await send({ user_id: 456, id: "sleep-1", type: "recovery.updated" });
    await syncWhoop(env);
    const { raw } = (await env.WHOOP_DB.prepare(
      "SELECT raw FROM recoveries WHERE cycle_id = 1"
    ).first<{
      raw: string;
    }>())!;
    expect(JSON.parse(raw).score.recovery_score).toBe(55);
  });

  it("deletes what WHOOP says is deleted", async () => {
    await connected();
    // Still listed: an older record would not be, and must go all the same.
    await send({ user_id: 456, id: "sleep-1", type: "sleep.deleted" });
    await send({ user_id: 456, id: "sleep-1", type: "recovery.deleted" });
    await send({ user_id: 456, id: "run-1", type: "workout.deleted" });
    await syncWhoop(env);
    expect(await ids("sleeps")).toEqual(["nap-1", "sleep-2"]);
    expect(await ids("recoveries", "cycle_id")).toEqual([2]);
    expect(await ids("workouts")).toEqual([]);
  });

  it("keeps an event it could not settle for the next run", async () => {
    await connected();
    const logged = captureErrors();
    whoop.pageSize = 1;
    whoop.failing.set("/v2/activity/sleep/sleep-1", 500);
    await send({ user_id: 456, id: "sleep-1", type: "sleep.updated" });
    await syncWhoop(env);
    expect(logged).toHaveBeenCalled();
    expect(await count("events")).toBe(1);
    whoop.failing.clear();
    await syncWhoop(env);
    expect(await count("events")).toBe(0);
  });
});
