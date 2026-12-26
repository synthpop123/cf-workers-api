import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { store } from "../src/lib/snapshot";
import { handleMisc, SECTION_BUDGET_MS } from "../src/misc";
import { flightsSite } from "../src/services/flights";
import { moviesSite } from "../src/services/movies";
import { musicSite } from "../src/services/music";
import { portfolioSite } from "../src/services/portfolio";
import { switchSite } from "../src/services/switch/site";
import { whoopSite } from "../src/services/whoop/site";
import { call, captureErrors } from "./helpers";

const SNAPSHOTS = [flightsSite, moviesSite, musicSite, portfolioSite, switchSite, whoopSite];

beforeEach(async () => {
  await Promise.all(SNAPSHOTS.map((snapshot) => env.CACHE.delete(snapshot.key)));
  // No upstream answers: every section must come from what is stored.
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("down", { status: 503 }));
});
afterEach(() => vi.restoreAllMocks());

const seed = () =>
  Promise.all(
    [flightsSite, moviesSite, musicSite, portfolioSite, whoopSite].map((snapshot) =>
      store(env, snapshot, JSON.stringify({ schemaVersion: snapshot.version, of: snapshot.key }))
    )
  );

describe("GET /misc", () => {
  it("bundles each stored snapshot verbatim under its section", async () => {
    await seed();
    await store(env, switchSite, JSON.stringify({ of: "switch" }));
    const response = await call("/misc");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      flights: { schemaVersion: flightsSite.version, of: "flights:site" },
      movies: { schemaVersion: moviesSite.version, of: "movies:site" },
      music: { schemaVersion: musicSite.version, of: "music:site" },
      portfolio: { schemaVersion: portfolioSite.version, of: "portfolio:site" },
      switch: { of: "switch" },
      whoop: { schemaVersion: whoopSite.version, of: "whoop:site" },
    });
  });

  it("nulls only the section that has nothing to serve", async () => {
    const logged = captureErrors();
    await seed();
    await env.CACHE.delete(musicSite.key);
    const body = await (await call("/misc")).json<Record<string, unknown>>();
    expect(body.music).toBeNull();
    expect(body.flights).not.toBeNull();
    expect(logged).toHaveBeenCalled();
  });

  it("nulls only the section whose stored copy cannot be read", async () => {
    const logged = captureErrors();
    await seed();
    const get = env.CACHE.getWithMetadata.bind(env.CACHE) as (...args: any[]) => Promise<any>;
    vi.spyOn(env.CACHE, "getWithMetadata").mockImplementation((async (
      key: string,
      ...rest: any[]
    ) => {
      if (key === musicSite.key) throw new Error("KV GET failed: 500");
      return get(key, ...rest);
    }) as any);
    const response = await call("/misc");
    expect(response.status).toBe(200);
    const body = await response.json<Record<string, unknown>>();
    expect(body.music).toBeNull();
    expect(body.flights).not.toBeNull();
    expect(body.portfolio).not.toBeNull();
    expect(logged).toHaveBeenCalled();
  });

  it("does not wait past its budget for a first composition, which still lands", async () => {
    const logged = captureErrors();
    await seed();
    await env.CACHE.delete(musicSite.key);
    let answer!: (text: string) => void;
    vi.spyOn(musicSite, "compose").mockReturnValue(new Promise((resolve) => (answer = resolve)));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const ctx = createExecutionContext();
      const pending = handleMisc(new Request("https://api.test/misc"), env, ctx);
      // Past the KV reads, to the point where the composition is awaited.
      await vi.waitFor(() => expect(musicSite.compose).toHaveBeenCalled());
      await vi.advanceTimersByTimeAsync(SECTION_BUDGET_MS);
      const body = await (await pending).json<Record<string, unknown>>();
      expect(body.music).toBeNull();
      expect(body.flights).not.toBeNull();
      answer('{"late":true}');
      await waitOnExecutionContext(ctx);
      expect(await env.CACHE.get(musicSite.key)).toBe('{"late":true}');
    } finally {
      vi.useRealTimers();
    }
    expect(logged).toHaveBeenCalled();
  });

  it("304s until any one section changes", async () => {
    await seed();
    const etag = (await call("/misc")).headers.get("ETag")!;
    const again = await call("/misc", { headers: { "If-None-Match": `W/${etag}` } });
    expect(again.status).toBe(304);

    await store(env, moviesSite, JSON.stringify({ schemaVersion: moviesSite.version, new: 1 }));
    const changed = await call("/misc", { headers: { "If-None-Match": etag } });
    expect(changed.status).toBe(200);
  });
});
