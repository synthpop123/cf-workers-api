/**
 * The public view: two weeks of recovery, sleep and strain, as chosen by
 * their owner. Sleep is lengths only. When it began and ended, and every
 * other reading, stay behind the key.
 */

import { shiftDays } from "../../lib/http";
import type { Snapshot } from "../../lib/snapshot";
import { type Day, readDays } from "./days";

/** Lockstep with SITE_SCHEMA_VERSION in the homepage's lib/client/whoop.ts. */
export const SITE_VERSION = 1;

const SITE_DAYS = 14;

export interface SiteDay {
  date: string;
  /** 0 to 100; null until the night has been scored. */
  recovery: number | null;
  /** 0 to 21, still growing on the latest day. */
  strain: number | null;
  /** Minutes asleep; the stages are the main sleep's. */
  sleep: { deep: number; rem: number; light: number; nap: number } | null;
}

export interface Site {
  schemaVersion: number;
  today: string;
  /** Dense and chronological, ending `today`. */
  days: SiteDay[];
}

function siteDay(date: string, day: Day | undefined): SiteDay {
  const { deepMinutes: deep, remMinutes: rem, lightMinutes: light } = day?.sleep ?? {};
  const strain = day?.strain.score ?? null;
  return {
    date,
    recovery: day?.recovery?.score ?? null,
    strain: strain === null ? null : Math.round(strain * 10) / 10,
    sleep:
      deep == null || rem == null || light == null
        ? null
        : { deep, rem, light, nap: day?.napMinutes ?? 0 },
  };
}

export const whoopSite: Snapshot = {
  key: "whoop:site",
  version: SITE_VERSION,
  compose: async (env, today) => {
    const first = shiftDays(today, 1 - SITE_DAYS);
    const read = await readDays(env.WHOOP_DB, first, today);
    const days = new Map(read.map((day) => [day.day, day]));
    const site: Site = {
      schemaVersion: SITE_VERSION,
      today,
      days: Array.from({ length: SITE_DAYS }, (_, i) => {
        const date = shiftDays(first, i);
        return siteDay(date, days.get(date));
      }),
    };
    return JSON.stringify(site);
  },
};
