/**
 * GET /misc — every snapshot lkwplus.com/misc draws, in one response.
 *
 * The page has six live sections, and six endpoints would mean six requests
 * racing for the first paint. Here the bundle is assembled from the stored
 * snapshot texts by concatenation — no parse, no re-serialization — so it
 * costs six KV reads and a hash:
 *
 *   {"flights":{…},"movies":{…},"music":{…},"portfolio":{…},"switch":{…},
 *    "whoop":{…}}
 *
 * Each section keeps its own `schemaVersion` and its own decoder on the
 * page. A section with nothing to serve is `null`, which fails only that
 * section there. That holds for every way one can fail: nothing stored and
 * an upstream down, a KV read that throws, or a first composition (the
 * deploy after a version bump) slower than the page will wait. The last
 * runs on behind the response, so the next load finds it stored.
 *
 * The ETag is derived from the section ETags, so the bundle 304s
 * exactly when none of them moved, and `Last-Modified` is the newest of
 * their change times.
 */

import { etagOf } from "./lib/http";
import { load, serve, type Snapshot, type Stored } from "./lib/snapshot";
import { flights, movies, music, portfolio, switchPlay, whoop } from "./services";

/** The sections, keyed in the bundle by service name. */
const SECTIONS = [flights, movies, music, portfolio, switchPlay, whoop];

/** How long one section may hold up the rest: well inside the ten seconds
 *  the page gives the whole request. Only a section with no usable copy
 *  ever composes inline, so a normal load never gets near it. */
export const SECTION_BUDGET_MS = 5_000;

async function section(
  env: Env,
  site: Snapshot,
  defer: (work: Promise<unknown>) => void
): Promise<Stored | null> {
  const work = load(env, site, defer).catch((error) => {
    console.error(`Reading ${site.key} failed`, error);
    return null;
  });
  let timer: number | null = null;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      console.error(`${site.key} took over ${SECTION_BUDGET_MS} ms; served without it`);
      defer(work);
      resolve(null);
    }, SECTION_BUDGET_MS);
  });
  const stored = await Promise.race([work, late]);
  clearTimeout(timer);
  return stored;
}

export async function handleMisc(
  request: Request,
  env: Env,
  ctx: ExecutionContext
): Promise<Response> {
  const defer = (work: Promise<unknown>) => ctx.waitUntil(work);
  const stored = await Promise.all(SECTIONS.map(({ site }) => section(env, site, defer)));
  const text = `{${SECTIONS.map(({ name }, i) => `"${name}":${stored[i]?.text ?? "null"}`).join(",")}}`;
  const etag = await etagOf(stored.map((entry) => entry?.meta.etag ?? "-").join(","));
  const changedAt = Math.max(0, ...stored.map((entry) => entry?.meta.changedAt ?? 0));
  return serve(request, { text, meta: { etag, changedAt } });
}
