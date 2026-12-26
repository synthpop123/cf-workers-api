/** WHOOP's side: a member's records, the pages that list them, the tokens. */

import { env } from "cloudflare:test";
import { vi } from "vitest";

const USER = 456;
export const KEY = { Authorization: "Bearer test-whoop-token" };

export const cycle = (id: number, start: string, end: string | null, strain = 10) => ({
  id,
  user_id: USER,
  start,
  ...(end && { end }),
  timezone_offset: "+08:00",
  score_state: "SCORED",
  score: { strain, kilojoule: 8000.5, average_heart_rate: 68, max_heart_rate: 141 },
  step_count: 9000,
});

export const sleep = (id: string, cycleId: number, start: string, end: string, nap = false) => ({
  id,
  cycle_id: cycleId,
  v1_id: 93845,
  user_id: USER,
  start,
  end,
  nap,
  score_state: "SCORED",
  score: {
    stage_summary: {
      total_in_bed_time_milli: 480 * 60_000,
      total_awake_time_milli: 30 * 60_000,
      total_light_sleep_time_milli: 240 * 60_000,
      total_slow_wave_sleep_time_milli: 90 * 60_000,
      total_rem_sleep_time_milli: 120 * 60_000,
      disturbance_count: 7,
    },
    sleep_needed: {
      baseline_milli: 450 * 60_000,
      need_from_sleep_debt_milli: 20 * 60_000,
      need_from_recent_strain_milli: 10 * 60_000,
      need_from_recent_nap_milli: 0,
    },
    respiratory_rate: 15.2,
    sleep_performance_percentage: 94,
    sleep_efficiency_percentage: 93.7,
  },
});

export const recovery = (cycleId: number, sleepId: string, score = 71) => ({
  cycle_id: cycleId,
  sleep_id: sleepId,
  user_id: USER,
  score_state: "SCORED",
  score: {
    user_calibrating: false,
    recovery_score: score,
    resting_heart_rate: 52,
    hrv_rmssd_milli: 61.4,
  },
});

export const workout = (id: string, start: string, end: string) => ({
  id,
  user_id: USER,
  start,
  end,
  sport_name: "running",
  score_state: "SCORED",
  score: { strain: 8.2, average_heart_rate: 140, max_heart_rate: 171, kilojoule: 1500 },
});

type Row = Record<string, unknown>;

export interface Upstream {
  userId: number;
  cycles: Row[];
  recoveries: Row[];
  sleeps: Row[];
  workouts: Row[];
  weight: number;
  /** Records on a page, to make a short history take several. */
  pageSize: number;
  /** Every request made, as `METHOD path`. */
  requests: string[];
  /** The refresh token that works; each use replaces it. */
  refreshToken: string;
  issued: number;
  /** Paths that fail, with the status they fail with. */
  failing: Map<string, number>;
}

/** Two days: the night into the 25th, and the night into the 26th. */
export const upstream = (): Upstream => ({
  userId: USER,
  cycles: [
    cycle(2, "2026-12-25T15:30:00.000Z", null, 4.5),
    cycle(1, "2026-12-24T17:00:00.000Z", "2026-12-25T15:30:00.000Z", 12.3),
  ],
  recoveries: [recovery(2, "sleep-2", 71), recovery(1, "sleep-1", 40)],
  sleeps: [
    sleep("sleep-2", 2, "2026-12-25T15:30:00.000Z", "2026-12-25T23:30:00.000Z"),
    sleep("nap-1", 1, "2026-12-25T05:00:00.000Z", "2026-12-25T05:40:00.000Z", true),
    sleep("sleep-1", 1, "2026-12-24T17:00:00.000Z", "2026-12-25T01:00:00.000Z"),
  ],
  // Begun at 23:00 on the 25th in Shanghai.
  workouts: [workout("run-1", "2026-12-25T15:00:00.000Z", "2026-12-25T15:25:00.000Z")],
  weight: 70,
  pageSize: 25,
  requests: [],
  refreshToken: "refresh-0",
  issued: 0,
  failing: new Map(),
});

const LISTS = new Map<string, "cycles" | "recoveries" | "sleeps" | "workouts">([
  ["/v2/cycle", "cycles"],
  ["/v2/recovery", "recoveries"],
  ["/v2/activity/sleep", "sleeps"],
  ["/v2/activity/workout", "workouts"],
]);

export function mockWhoop(state: Upstream) {
  const missing = () => new Response("", { status: 404 });
  const found = (row: Row | undefined) => (row ? Response.json(row) : missing());

  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    if (url.origin !== "https://api.prod.whoop.com") throw new Error(`Unexpected URL: ${url}`);
    const path = url.pathname.replace("/developer", "");
    state.requests.push(`${init?.method ?? "GET"} ${path}`);
    const failure = state.failing.get(path);
    if (failure) return new Response("", { status: failure });

    if (path === "/oauth/oauth2/token") {
      const form = init?.body as URLSearchParams;
      const valid =
        form.get("client_secret") === "test-whoop-secret" &&
        (form.get("grant_type") === "refresh_token"
          ? form.get("refresh_token") === state.refreshToken
          : form.get("code") === "good-code");
      if (!valid) return new Response("", { status: 400 });
      state.issued += 1;
      state.refreshToken = `refresh-${state.issued}`;
      return Response.json({
        access_token: `access-${state.issued}`,
        refresh_token: state.refreshToken,
        expires_in: 3600,
      });
    }
    if (new Headers(init?.headers).get("Authorization") !== `Bearer access-${state.issued}`) {
      return new Response("", { status: 401 });
    }

    const list = LISTS.get(path);
    if (list) {
      const from = Number(url.searchParams.get("nextToken") ?? 0);
      const to = from + state.pageSize;
      return Response.json({
        records: state[list].slice(from, to),
        ...(to < state[list].length && { next_token: String(to) }),
      });
    }
    if (path === "/v2/user/profile/basic") {
      return Response.json({ user_id: state.userId, email: "me@example.test", first_name: "Me" });
    }
    if (path === "/v2/user/measurement/body") {
      return Response.json({
        height_meter: 1.8,
        weight_kilogram: state.weight,
        max_heart_rate: 195,
      });
    }
    const recoveryOf = /^\/v2\/cycle\/(\d+)\/recovery$/.exec(path);
    if (recoveryOf) {
      return found(state.recoveries.find((row) => row.cycle_id === Number(recoveryOf[1])));
    }
    const one = /^\/v2\/activity\/(sleep|workout)\/(.+)$/.exec(path);
    if (one)
      return found(state[`${one[1]}s` as "sleeps" | "workouts"].find((r) => r.id === one[2]));
    throw new Error(`Unexpected WHOOP path: ${path}`);
  });
}

export async function clearWhoop(): Promise<void> {
  const tables =
    "connection oauth_states events backfill cycles recoveries sleeps workouts body_measurements";
  await env.WHOOP_DB.batch(
    tables.split(" ").map((table) => env.WHOOP_DB.prepare(`DELETE FROM ${table}`))
  );
}
