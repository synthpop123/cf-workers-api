/** Everything written to or claimed from `WHOOP_DB`, except the API's reads. */

import { COLLECTION_NAMES, COLLECTIONS, type Collection, type Json, type Tokens } from "./client";

export interface Connection {
  userId: number;
  tokens: Tokens;
  polledAt: number;
  describedOn: string | null;
}

export interface WhoopEvent {
  type: string;
  object_id: string;
  received_at: number;
}

/** How long an authorization may take from link to callback. */
const STATE_TTL_MS = 10 * 60_000;

/** Longer than any sync, shorter than the heartbeat. */
const LEASE_MS = 4 * 60_000;

/** An event that could not be settled in this long is dropped. */
const EVENT_TTL_MS = 24 * 3600_000;

const EVENTS_PER_SYNC = 10;

/** Mint the `state` of one authorization: eight characters, WHOOP's rule. */
export async function issueState(db: D1Database): Promise<string> {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  const state = btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_");
  const now = Date.now();
  await db.batch([
    db.prepare("DELETE FROM oauth_states WHERE expires_at <= ?").bind(now),
    db.prepare("INSERT INTO oauth_states VALUES (?, ?)").bind(state, now + STATE_TTL_MS),
  ]);
  return state;
}

export async function redeemState(db: D1Database, state: string): Promise<boolean> {
  const { meta } = await db
    .prepare("DELETE FROM oauth_states WHERE state = ? AND expires_at > ?")
    .bind(state, Date.now())
    .run();
  return meta.changes === 1;
}

/**
 * Keep the tokens of a finished authorization and queue the whole history to
 * be read (again, on a reconnect, which closes whatever gap there was). Only
 * the first account ever connected may connect: false for any other.
 */
export async function connect(
  db: D1Database,
  profile: Json & { user_id: number },
  tokens: Tokens
): Promise<boolean> {
  const { meta } = await db
    .prepare(
      `INSERT INTO connection
         (id, user_id, access_token, refresh_token, expires_at, connected_at, raw)
       VALUES (1, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         access_token = excluded.access_token,
         refresh_token = excluded.refresh_token,
         expires_at = excluded.expires_at,
         connected_at = excluded.connected_at,
         raw = excluded.raw
       WHERE user_id = excluded.user_id`
    )
    .bind(
      profile.user_id,
      tokens.access,
      tokens.refresh,
      tokens.expiresAt,
      Date.now(),
      JSON.stringify(profile)
    )
    .run();
  if (meta.changes === 0) return false;
  await db
    .prepare("INSERT OR REPLACE INTO backfill (collection) SELECT value FROM json_each(?)")
    .bind(JSON.stringify(COLLECTION_NAMES))
    .run();
  return true;
}

/** Take the connection for one sync. Null when nobody has connected, or
 *  another sync holds it. */
export async function claim(db: D1Database): Promise<Connection | null> {
  const now = Date.now();
  const row = await db
    .prepare("UPDATE connection SET leased_until = ? WHERE leased_until <= ? RETURNING *")
    .bind(now + LEASE_MS, now)
    .first<{
      user_id: number;
      access_token: string;
      refresh_token: string;
      expires_at: number;
      polled_at: number;
      described_on: string | null;
    }>();
  return (
    row && {
      userId: row.user_id,
      tokens: { access: row.access_token, refresh: row.refresh_token, expiresAt: row.expires_at },
      polledAt: row.polled_at,
      describedOn: row.described_on,
    }
  );
}

export const release = (db: D1Database) =>
  db.prepare("UPDATE connection SET leased_until = 0").run();

/** Replace the tokens `spent` was refreshed into, unless a reconnect has
 *  stored newer ones meanwhile. */
export const saveTokens = (db: D1Database, tokens: Tokens, spent: string) =>
  db
    .prepare(
      `UPDATE connection SET access_token = ?, refresh_token = ?, expires_at = ?
       WHERE refresh_token = ?`
    )
    .bind(tokens.access, tokens.refresh, tokens.expiresAt, spent)
    .run();

export const markPolled = (db: D1Database) =>
  db.prepare("UPDATE connection SET polled_at = ?").bind(Date.now()).run();

/** When the newest records were last read, or null for never. */
export const lastPoll = async (db: D1Database): Promise<number | null> =>
  (await db.prepare("SELECT polled_at FROM connection").first<number>("polled_at")) || null;

/** The profile, and the body measurements if they are not the last ones. */
export const describe = (db: D1Database, today: string, profile: Json, body: Json) =>
  db.batch([
    db
      .prepare("UPDATE connection SET raw = ?, described_on = ?")
      .bind(JSON.stringify(profile), today),
    db
      .prepare(
        `INSERT INTO body_measurements (day, raw)
         SELECT ?1, ?2
         WHERE ?2 IS NOT (SELECT raw FROM body_measurements ORDER BY day DESC LIMIT 1)
         ON CONFLICT (day) DO UPDATE SET raw = excluded.raw`
      )
      .bind(today, JSON.stringify(body)),
  ]);

/** Table and column names come from COLLECTIONS, never from a request. */
const upsert = (db: D1Database, collection: Collection, records: Json[]) => {
  const { key } = COLLECTIONS[collection];
  return db
    .prepare(
      `INSERT INTO ${collection} (${key}, raw)
       SELECT json_extract(value, '$.${key}'), value FROM json_each(?) WHERE true
       ON CONFLICT (${key}) DO UPDATE SET raw = excluded.raw WHERE raw IS NOT excluded.raw`
    )
    .bind(JSON.stringify(records));
};

export const put = (db: D1Database, collection: Collection, records: Json[]) =>
  upsert(db, collection, records).run();

/**
 * Store the newest page, and drop what it no longer lists in the span it
 * covers. A deleted sleep merges two cycles without an event for either, and
 * a cycle left behind would be a second row for its day. Recoveries carry no
 * start; one whose cycle is gone is never read.
 */
export async function putNewest(
  db: D1Database,
  collection: Collection,
  records: Json[]
): Promise<void> {
  if (records.length === 0) return;
  const statements = [upsert(db, collection, records)];
  if (collection !== "recoveries") {
    const oldest = records.map((record) => String(record.start)).sort()[0];
    statements.push(
      db
        .prepare(
          `DELETE FROM ${collection}
           WHERE start >= ? AND id NOT IN (SELECT value FROM json_each(?))`
        )
        .bind(oldest, JSON.stringify(records.map((record) => record.id)))
    );
  }
  await db.batch(statements);
}

export const remove = (db: D1Database, collection: "sleeps" | "workouts", id: string) =>
  db.prepare(`DELETE FROM ${collection} WHERE id = ?`).bind(id).run();

export const removeRecovery = (db: D1Database, sleepId: string) =>
  db.prepare("DELETE FROM recoveries WHERE sleep_id = ?").bind(sleepId).run();

/** Queue an event from WHOOP, if it is about the connected account. */
export const enqueue = (db: D1Database, userId: number, type: string, objectId: string) =>
  db
    .prepare(
      `INSERT INTO events (type, object_id, received_at)
       SELECT ?, ?, ? FROM connection WHERE user_id = ?
       ON CONFLICT (type, object_id) DO UPDATE SET received_at = excluded.received_at`
    )
    .bind(type, objectId, Date.now(), userId)
    .run();

/** The oldest events waiting, once the hopeless ones are dropped. */
export async function queuedEvents(db: D1Database): Promise<WhoopEvent[]> {
  const [, { results }] = await db.batch<WhoopEvent>([
    db.prepare("DELETE FROM events WHERE received_at <= ?").bind(Date.now() - EVENT_TTL_MS),
    db.prepare("SELECT * FROM events ORDER BY received_at LIMIT ?").bind(EVENTS_PER_SYNC),
  ]);
  return results;
}

/** Remove a settled event, unless the same one arrived again meanwhile. */
export const dequeue = (db: D1Database, event: WhoopEvent) =>
  db
    .prepare("DELETE FROM events WHERE type = ? AND object_id = ? AND received_at = ?")
    .bind(event.type, event.object_id, event.received_at)
    .run();

export async function pendingBackfill(
  db: D1Database
): Promise<{ collection: Collection; next_token: string | null }[]> {
  const { results } = await db
    .prepare("SELECT collection, next_token FROM backfill ORDER BY collection")
    .all<{ collection: Collection; next_token: string | null }>();
  return results;
}

/** Record where a collection's history goes on; `done` when it does not. */
export const advanceBackfill = (
  db: D1Database,
  collection: Collection,
  nextToken: string | null,
  done: boolean
) =>
  (done
    ? db.prepare("DELETE FROM backfill WHERE collection = ?").bind(collection)
    : db
        .prepare("UPDATE backfill SET next_token = ? WHERE collection = ?")
        .bind(nextToken, collection)
  ).run();
