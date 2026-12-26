/**
 * The read API behind `WHOOP_API_TOKEN`, for the owner's own assistants.
 * Unlike a public view it hands WHOOP's records over whole, less the
 * account's id. `openapi.ts` describes it to whoever holds the key.
 */

import { DATE_RE, isAuthorized, isoToday, json, shiftDays } from "../../lib/http";
import type { Handler, Route } from "../../lib/router";
import type { Collection } from "./client";
import { readDays } from "./days";
import { OPENAPI } from "./openapi";

/** What a request without a range gets, and the most one may ask for. */
export const DEFAULT_DAYS = 30;
export const MAX_DAYS = 366;

export const keyed =
  (handler: Handler): Handler =>
  async (request, env, ctx) =>
    (await isAuthorized(request, env.WHOOP_API_TOKEN))
      ? handler(request, env, ctx)
      : json({ error: "Unauthorized" }, 401);

/** Private, and too personal to leave in any cache on the way. */
const reply = (data: unknown) => json(data, 200, { "Cache-Control": "private, no-store" });

const isDay = (value: string) =>
  DATE_RE.test(value) &&
  !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) &&
  shiftDays(value, 0) === value;

/** `?start=&end=` as days, or what is wrong with them. */
function rangeOf(request: Request): { start: string; end: string } | string {
  const query = new URL(request.url).searchParams;
  const end = query.get("end") ?? isoToday();
  if (!isDay(end)) return "end must be a date, YYYY-MM-DD";
  const start = query.get("start") ?? shiftDays(end, 1 - DEFAULT_DAYS);
  if (!isDay(start)) return "start must be a date, YYYY-MM-DD";
  if (start > end) return "start must not be after end";
  if (start < shiftDays(end, 1 - MAX_DAYS)) return `A range holds at most ${MAX_DAYS} days`;
  return { start, end };
}

const ranged = (
  read: (db: D1Database, start: string, end: string) => Promise<unknown[]>
): Handler =>
  keyed(async (request, env) => {
    const range = rangeOf(request);
    if (typeof range === "string") return json({ error: range }, 400);
    const { start, end } = range;
    return reply({ start, end, records: await read(env.WHOOP_DB, start, end) });
  });

/** Which day each kind of record is filed under: `days` for a cycle and its
 *  recovery, the day a sleep ended, the day a workout began. */
const SOURCES: Record<Collection, string> = {
  cycles: "SELECT day, raw, start FROM days JOIN cycles ON id = cycle_id",
  recoveries: `SELECT day, r.raw, start FROM days
    JOIN cycles ON id = days.cycle_id JOIN recoveries r ON r.cycle_id = id`,
  sleeps: `SELECT date("end", '+8 hours') AS day, raw, start FROM sleeps`,
  workouts: "SELECT date(start, '+8 hours') AS day, raw, start FROM workouts",
};

const records = (collection: Collection) =>
  ranged(async (db, start, end) => {
    const { results } = await db
      .prepare(
        `SELECT day, json_remove(raw, '$.user_id', '$.v1_id') AS raw
         FROM (${SOURCES[collection]}) WHERE day BETWEEN ? AND ? ORDER BY start DESC`
      )
      .bind(start, end)
      .all<{ day: string; raw: string }>();
    return results.map(({ day, raw }) => ({ day, ...JSON.parse(raw) }));
  });

const body = keyed(async (_request, env) => {
  const { results } = await env.WHOOP_DB.prepare(
    "SELECT day, raw FROM body_measurements ORDER BY day DESC"
  ).all<{ day: string; raw: string }>();
  return reply({ records: results.map(({ day, raw }) => ({ day, ...JSON.parse(raw) })) });
});

export const apiRoutes: Route[] = [
  ["GET /whoop/openapi.json", () => json(OPENAPI)],
  ["GET /whoop/api/days", ranged(readDays)],
  ["GET /whoop/api/cycles", records("cycles")],
  ["GET /whoop/api/recoveries", records("recoveries")],
  ["GET /whoop/api/sleeps", records("sleeps")],
  ["GET /whoop/api/workouts", records("workouts")],
  ["GET /whoop/api/body", body],
];
