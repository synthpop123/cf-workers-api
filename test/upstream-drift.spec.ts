/**
 * An upstream that answers 200 with something else — a maintenance page, a
 * renamed field on every row — must fail the composition, so the last good
 * snapshot keeps serving and /health notices. An upstream that says it has
 * nothing is believed.
 */

import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { narrowRows } from "../src/lib/narrow";
import { refresh, type Snapshot } from "../src/lib/snapshot";
import { flightsSite } from "../src/services/flights";
import { moviesSite } from "../src/services/movies";
import { musicSite } from "../src/services/music";
import { upstream as flight } from "./flights/fixtures";

const STATS = {
  listen_count: 19,
  track_count: 1,
  album_count: 1,
  artist_count: 1,
  minutes_listened: 60,
  days_active: 1,
  longest_streak: 1,
  avg_daily_plays: 19,
};
const LISTEN = { time: "2026-09-26T05:50:34Z", track: { id: 1, title: "Track", artists: [] } };

const koito = (activity: unknown[], items: unknown[]) => (url: string) =>
  url.includes("/stats")
    ? Response.json(STATS)
    : url.includes("/listen-activity")
      ? Response.json({ activity })
      : Response.json({ items });
const airtrail = (flights: unknown[]) => () => Response.json({ success: true, flights });
const letterboxd = (body: string) => () => new Response(body);
const rss = (items: string) =>
  `<?xml version="1.0"?><rss version="2.0"><channel>${items}</channel></rss>`;
const film = (tag: string) =>
  `<item><link>https://letterboxd.com/lkw123/film/x/</link><letterboxd:${tag}>2026-09-20</letterboxd:${tag}><letterboxd:filmTitle>X</letterboxd:filmTitle></item>`;

const day = (key: string) => ({ start_time: "2026-09-26T00:00:00+08:00", [key]: 19 });
const { date, ...undated } = flight();

const CASES: [
  name: string,
  snapshot: Snapshot,
  good: (url: string) => Response,
  drifted: (url: string) => Response,
  empty: (url: string) => Response,
][] = [
  [
    "Letterboxd answering a maintenance page",
    moviesSite,
    letterboxd(rss(film("watchedDate"))),
    letterboxd("<!DOCTYPE html><title>Back soon</title>"),
    letterboxd(rss("")),
  ],
  [
    "Letterboxd renaming the watched date",
    moviesSite,
    letterboxd(rss(film("watchedDate"))),
    letterboxd(rss(film("watchedOn"))),
    letterboxd(rss("")),
  ],
  [
    "AirTrail renaming the date",
    flightsSite,
    airtrail([flight()]),
    airtrail([{ ...undated, departureDate: date }]),
    airtrail([]),
  ],
  [
    "Koito renaming the play count",
    musicSite,
    koito([day("listens")], [LISTEN]),
    koito([day("plays")], [LISTEN]),
    koito([], []),
  ],
  [
    "Koito renaming a listen's track",
    musicSite,
    koito([day("listens")], [LISTEN]),
    koito([day("listens")], [{ time: LISTEN.time, song: LISTEN.track }]),
    koito([], []),
  ],
];

beforeEach(() =>
  Promise.all([moviesSite, flightsSite, musicSite].map(({ key }) => env.CACHE.delete(key)))
);
afterEach(() => vi.restoreAllMocks());

describe("an upstream that changed shape under a 200", () => {
  it.each(CASES)("%s keeps the last good snapshot", async (_, snapshot, good, drifted, empty) => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const answer = (respond: (url: string) => Response) =>
      fetchSpy.mockImplementation(async (input) =>
        respond(input instanceof Request ? input.url : String(input))
      );

    answer(good);
    const before = await refresh(env, snapshot);
    answer(drifted);
    await expect(refresh(env, snapshot)).rejects.toThrow();
    expect(await env.CACHE.get(snapshot.key)).toBe(before.text);

    answer(empty);
    expect((await refresh(env, snapshot)).text).not.toBe(before.text);
  });
});

describe("narrowRows", () => {
  const odd = (n: number) => (n % 2 === 1 ? n : null);
  it("leaves out a row that does not fit, and throws when none does", () => {
    expect(narrowRows("x", [1, 2, 3], odd)).toEqual([1, 3]);
    expect(narrowRows("x", [], odd)).toEqual([]);
    expect(() => narrowRows("x", [2, 4], odd)).toThrow("none of 2 rows");
  });
});
