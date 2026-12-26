/**
 * One sync, run by every heartbeat. It is the only thing that reads WHOOP
 * with the stored tokens: a refresh token works once, and spending one twice
 * can end the authorization, so the webhook only queues events for it.
 *
 * Most runs find nothing to do. Otherwise, within one request budget:
 *   1. the newest page of every collection, when an event is waiting or the
 *      last look is half an hour old (cycles have no events, and today's
 *      strain moves all day);
 *   2. events about records older than those pages, one by one;
 *   3. the profile and body measurements, once a day;
 *   4. with what is left, the next pages of a history still being read;
 *   5. the public view, from what is now stored.
 */

import { isoToday } from "../../lib/http";
import { isNumber } from "../../lib/narrow";
import { refresh } from "../../lib/snapshot";
import { COLLECTION_NAMES, type Collection, refreshTokens, Whoop, WhoopError } from "./client";
import { whoopSite } from "./site";
import {
  advanceBackfill,
  claim,
  type Connection,
  dequeue,
  describe,
  markPolled,
  pendingBackfill,
  put,
  putNewest,
  queuedEvents,
  release,
  remove,
  removeRecovery,
  saveTokens,
  type WhoopEvent,
} from "./store";

const POLL_EVERY_MS = 30 * 60_000;

/** Requests a run may make. The heartbeat's other jobs share the 50 an
 *  invocation gets, and the portfolio job alone takes two dozen. */
const REQUESTS_PER_SYNC = 10;

/** An access token this close to its end is refreshed first. */
const EXPIRY_MARGIN_MS = 2 * 60_000;

async function open(env: Env, { tokens }: Connection): Promise<Whoop> {
  if (tokens.expiresAt - Date.now() > EXPIRY_MARGIN_MS) {
    return new Whoop(tokens.access, REQUESTS_PER_SYNC);
  }
  const fresh = await refreshTokens(env, tokens.refresh);
  await saveTokens(env.WHOOP_DB, fresh, tokens.refresh);
  return new Whoop(fresh.access, REQUESTS_PER_SYNC - 1);
}

/** Read the newest page of everything. Answers the ids each page held, a
 *  recovery's being its sleep's, as in WHOOP's events. */
async function poll(db: D1Database, whoop: Whoop): Promise<Map<Collection, Set<unknown>>> {
  const seen = new Map<Collection, Set<unknown>>();
  for (const collection of COLLECTION_NAMES) {
    const { records } = await whoop.page(collection);
    await putNewest(db, collection, records);
    const id = collection === "recoveries" ? "sleep_id" : "id";
    seen.set(collection, new Set(records.map((record) => record[id])));
  }
  await markPolled(db);
  return seen;
}

async function settle(
  db: D1Database,
  whoop: Whoop,
  { type, object_id: id }: WhoopEvent,
  seen: Map<Collection, Set<unknown>>
): Promise<void> {
  switch (type) {
    case "sleep.deleted":
      await remove(db, "sleeps", id);
      return;
    case "workout.deleted":
      await remove(db, "workouts", id);
      return;
    case "recovery.deleted":
      await removeRecovery(db, id);
      return;
    case "workout.updated": {
      if (seen.get("workouts")?.has(id)) return;
      const workout = await whoop.one("workouts", id);
      if (workout) await put(db, "workouts", [workout]);
      return;
    }
    case "sleep.updated":
    case "recovery.updated": {
      const collection = type === "sleep.updated" ? "sleeps" : "recoveries";
      if (seen.get(collection)?.has(id)) return;
      const sleep = await whoop.one("sleeps", id);
      if (!sleep) return;
      await put(db, "sleeps", [sleep]);
      if (collection === "sleeps" || !isNumber(sleep.cycle_id)) return;
      const recovery = await whoop.recoveryOf(sleep.cycle_id);
      if (recovery) await put(db, "recoveries", [recovery]);
    }
  }
}

async function backfill(
  db: D1Database,
  whoop: Whoop,
  pending: Awaited<ReturnType<typeof pendingBackfill>>
): Promise<void> {
  for (const { collection, next_token } of pending) {
    let token = next_token;
    while (whoop.remaining > 0) {
      try {
        const { records, nextToken } = await whoop.page(collection, token);
        await put(db, collection, records);
        await advanceBackfill(db, collection, nextToken, nextToken === null);
        token = nextToken;
      } catch (error) {
        // A page token WHOOP no longer takes: start over next time.
        if (token && error instanceof WhoopError && error.status === 400) {
          await advanceBackfill(db, collection, null, false);
        }
        throw error;
      }
      if (token === null) break;
    }
  }
}

export async function syncWhoop(env: Env): Promise<void> {
  const db = env.WHOOP_DB;
  const connection = await claim(db);
  if (!connection) return;
  try {
    const events = await queuedEvents(db);
    const pending = await pendingBackfill(db);
    const due = events.length > 0 || Date.now() - connection.polledAt >= POLL_EVERY_MS;
    if (!due && pending.length === 0) return;

    const whoop = await open(env, connection);
    if (due) {
      const seen = await poll(db, whoop);
      for (const event of events) {
        // A recovery takes two requests. What does not fit waits its turn.
        if (whoop.remaining < 2) break;
        try {
          await settle(db, whoop, event, seen);
          await dequeue(db, event);
        } catch (error) {
          console.error(`WHOOP ${event.type} not settled`, error);
        }
      }
      const today = isoToday();
      if (connection.describedOn !== today && whoop.remaining >= 2) {
        await describe(db, today, await whoop.profile(), await whoop.body());
      }
    }
    await backfill(db, whoop, pending);
    await refresh(env, whoopSite);
  } finally {
    await release(db);
  }
}
