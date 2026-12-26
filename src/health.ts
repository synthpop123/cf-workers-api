/**
 * GET /health — liveness, and whether every view is as fresh as its
 * schedule promises.
 *
 * A job that fails only logs, and a read keeps answering with the last
 * good copy, so nothing public showed that a view had stopped moving (an
 * expired Nintendo session fails the Switch sync every morning, quietly).
 * Every snapshot is rewritten at least once a day, since the day it is
 * composed as of is part of it; so a view whose stored day is not today
 * once its first run of the day is past is overdue, and the answer is a
 * 503 an uptime monitor can alarm on. The tokens view is written by
 * submissions, which no schedule promises: it is reported, never overdue.
 *
 * That day proves an upstream answered only where composing asks one. The
 * Switch view is composed from D1, and any read past midnight composes it
 * again, so its day turns over with the sync dead: a service like that
 * names its last sync (`Service.syncedAt`), which must be of today as well.
 *
 * One KV list carries every entry's metadata, so this reads no bodies.
 */

import { isoToday, json } from "./lib/http";
import type { Service } from "./lib/service";
import type { SnapshotMeta } from "./lib/snapshot";
import { minuteOfDay } from "./schedule";
import { SERVICES } from "./services";

/** Minutes past midnight (TIME_ZONE) by which each scheduled view has
 *  been recomposed for the day, with slack for a slow run: the heartbeat
 *  jobs all run at 00:00 or 00:05 (whoop within half an hour of its last
 *  poll), the Switch sync at 09:00. */
export const DUE_BY: Readonly<Record<string, number>> = {
  switch: 9 * 60 + 30,
  flights: 30,
  music: 30,
  movies: 30,
  memos: 30,
  portfolio: 30,
  now: 30,
  homelab: 30,
  whoop: 45,
};

interface ViewHealth {
  day: string | null;
  changedAt: string | null;
  /** The last sync that succeeded, for a service that has one. */
  syncedAt?: string | null;
  overdue: boolean;
}

export async function handleHealth(_request: Request, env: Env): Promise<Response> {
  const now = new Date();
  const today = isoToday(now);
  const minute = minuteOfDay(now);
  const { keys } = await env.CACHE.list<SnapshotMeta>();
  const stored = new Map(keys.map((key) => [key.name, key.metadata]));
  const views: Record<string, ViewHealth> = {};
  for (const { name, site, syncedAt } of SERVICES as readonly Service[]) {
    const meta = stored.get(site.key);
    const dueBy = DUE_BY[name];
    let current = meta?.day === today;
    let synced: { syncedAt: string | null } | undefined;
    if (syncedAt) {
      // A sync nobody can vouch for is not a healthy one.
      const at = await syncedAt(env).catch((error) => {
        console.error(`Reading the last ${name} sync failed`, error);
        return null;
      });
      current &&= at !== null && isoToday(new Date(at)) === today;
      synced = { syncedAt: at === null ? null : new Date(at).toISOString() };
    }
    views[name] = {
      day: meta?.day ?? null,
      changedAt: meta ? new Date(meta.changedAt).toISOString() : null,
      ...synced,
      overdue: dueBy !== undefined && minute >= dueBy && !current,
    };
  }
  const ok = Object.values(views).every((view) => !view.overdue);
  return json({ ok, services: SERVICES.map(({ name }) => name), views }, ok ? 200 : 503);
}
