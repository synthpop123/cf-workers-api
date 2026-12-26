import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiRoutes } from "../../src/services/whoop/api";
import type { Day } from "../../src/services/whoop/days";
import { OPENAPI } from "../../src/services/whoop/openapi";
import type { Site } from "../../src/services/whoop/site";
import { put } from "../../src/services/whoop/store";
import { call } from "../helpers";
import { clearWhoop, cycle, KEY, upstream } from "./fixtures";

const get = async <T>(path: string): Promise<{ status: number; body: T }> => {
  const response = await call(path, { headers: KEY });
  return { status: response.status, body: await response.json<T>() };
};
const days = async (query = "") =>
  (await get<{ records: Day[] }>(`/whoop/api/days${query}`)).body.records;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-26T02:00:00Z") });
  await clearWhoop();
  const { cycles, recoveries, sleeps, workouts } = upstream();
  await put(env.WHOOP_DB, "cycles", cycles);
  await put(env.WHOOP_DB, "recoveries", recoveries);
  await put(env.WHOOP_DB, "sleeps", sleeps);
  await put(env.WHOOP_DB, "workouts", workouts);
});
afterEach(() => vi.useRealTimers());

describe("the keyed API", () => {
  const paths = apiRoutes.map(([route]) => route.split(" ")[1]);
  const keyedPaths = paths.filter((path) => path.startsWith("/whoop/api/"));

  it.each(keyedPaths)("%s needs the key and is never cached", async (path) => {
    expect((await call(path)).status).toBe(401);
    expect((await call(path, { headers: { Authorization: "Bearer wrong" } })).status).toBe(401);
    const response = await call(path, { headers: KEY });
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("is described in full by the public document", async () => {
    const response = await call("/whoop/openapi.json");
    expect(await response.json()).toEqual(OPENAPI);
    expect(Object.keys(OPENAPI.paths)).toEqual(keyedPaths);
  });

  it("describes exactly the fields a day has", async () => {
    const { schema } = OPENAPI.paths["/whoop/api/days"].get.responses[200].content[
      "application/json"
    ] as {
      schema: any;
    };
    const { properties } = schema.properties.records.items;
    const [, day] = await days();
    expect(Object.keys(properties)).toEqual(Object.keys(day));
    for (const part of ["recovery", "sleep", "strain"] as const) {
      expect(Object.keys(properties[part].properties)).toEqual(Object.keys(day[part]!));
    }
    expect(Object.keys(properties.workouts.items.properties)).toEqual(Object.keys(day.workouts[0]));
  });
});

describe("GET /whoop/api/days", () => {
  it("joins a day under the date its owner woke up on", async () => {
    const [today, yesterday] = await days();
    expect(today).toMatchObject({
      day: "2026-12-26",
      recovery: { score: 71, hrvMs: 61.4, restingHeartRate: 52, spo2: null },
      sleep: { asleepMinutes: 450, neededMinutes: 480, performance: 94, consistency: null },
      napMinutes: 0,
      strain: { score: 4.5, ongoing: true },
      workouts: [],
    });
    // The run started at 23:00, inside the cycle that closed at 23:30.
    expect(yesterday).toMatchObject({
      day: "2026-12-25",
      sleep: { end: "2026-12-25T01:00:00.000Z" },
      napMinutes: 450,
      strain: { score: 12.3, ongoing: false },
      workouts: [{ sport: "running", strain: 8.2 }],
    });
  });

  it("dates a cycle nothing was slept in, on either side of midnight", async () => {
    await clearWhoop();
    await put(env.WHOOP_DB, "cycles", [
      cycle(9, "2026-12-20T15:00:00.000Z", "2026-12-21T17:00:00.000Z"), // 23:00 on the 20th
      cycle(10, "2026-12-21T17:00:00.000Z", null), // 01:00 on the 22nd
    ]);
    const read = await days();
    expect(read.map(({ day }) => day)).toEqual(["2026-12-22", "2026-12-21"]);
    expect(read[0]).toMatchObject({ recovery: null, sleep: null, workouts: [] });
  });

  it("takes a range of days, both ends included", async () => {
    const range = async (query: string) => (await days(query)).map(({ day }) => day);
    expect(await range("?start=2026-12-25&end=2026-12-25")).toEqual(["2026-12-25"]);
    expect(await range("?start=2026-12-25")).toEqual(["2026-12-26", "2026-12-25"]);
    expect(await range("?end=2026-12-24")).toEqual([]);
  });

  it.each(["?start=yesterday", "?end=2026-02-30", "?start=2026-12-27", "?start=2025-12-01"])(
    "refuses %s",
    async (query) => {
      const { status, body } = await get<{ error: string }>(`/whoop/api/days${query}`);
      expect(status).toBe(400);
      expect(body.error).toBeTruthy();
    }
  );
});

describe("WHOOP's own records", () => {
  it("are whole, but for the ids of the account", async () => {
    const { body } = await get<{ records: Record<string, unknown>[] }>("/whoop/api/sleeps");
    const { user_id, v1_id, ...rest } = upstream().sleeps[0] as Record<string, unknown>;
    expect(body.records).toHaveLength(3);
    expect(body.records[0]).toEqual({ day: "2026-12-26", ...rest });
  });

  it("are filed under the same day as in /days", async () => {
    for (const kind of ["cycles", "recoveries"]) {
      const { body } = await get<{ records: { day: string }[] }>(
        `/whoop/api/${kind}?start=2026-12-25&end=2026-12-25`
      );
      expect(body.records.map(({ day }) => day)).toEqual(["2026-12-25"]);
    }
  });
});

describe("GET /whoop/site", () => {
  it("shows two dense weeks of the chosen figures and nothing else", async () => {
    await env.CACHE.delete("whoop:site");
    const site = await (await call("/whoop/site")).json<Site>();
    expect(site.days).toHaveLength(14);
    expect(site.days[0]).toEqual({
      date: "2026-12-13",
      recovery: null,
      strain: null,
      sleep: null,
    });
    expect(site.days.slice(-2)).toEqual([
      {
        date: "2026-12-25",
        recovery: 40,
        strain: 12.3,
        sleep: { deep: 90, rem: 120, light: 240, nap: 450 },
      },
      {
        date: "2026-12-26",
        recovery: 71,
        strain: 4.5,
        sleep: { deep: 90, rem: 120, light: 240, nap: 0 },
      },
    ]);
  });
});
