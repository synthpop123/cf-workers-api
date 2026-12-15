/**
 * Company logos, mirrored into R2 (`portfolio/logos/…`) from logo.dev's
 * ticker lookup, so the holdings table loads them from img.lkwplus.com
 * and no visitor's browser ever asks logo.dev (or carries its key).
 *
 * The page draws a logo at 28px; 96×96 WebP covers that at 3×. A ticker's
 * logo almost never changes, so the key is the ticker and the size alone:
 * it is copied once, and a key the previous body already links is taken
 * as stored without asking R2. Nothing in the source URL says when the
 * artwork did change, so that is said by hand: raise the entry in
 * `REVISIONS`, which makes a new key. (Deleting the object would not do:
 * the body still links it, and browsers hold it as immutable for a year.)
 *
 * `fallback=404` makes an unknown ticker a miss rather than logo.dev's
 * lettered placeholder, so the page draws its own monogram instead.
 *
 * Brokers are looked up the same way by their site's domain, which
 * `BROKERS` names per account (`portfolio/brokers/<domain>-96.webp`).
 */

import { mirrorImage, publicUrl, type Size } from "../../lib/images";
import { BROKERS } from "./compose";

const SIZE: Size = { width: 96, height: 96 };
const TICKER_RE = /^[A-Z0-9][A-Z0-9.-]{0,15}$/;

/** How many times a logo has been replaced, by ticker or broker domain;
 *  absent means never. */
const REVISIONS: ReadonlyMap<string, number> = new Map([]);

/** The object key of a logo at its current revision. */
export function objectKey(
  folder: "logos" | "brokers",
  name: string,
  revisions: ReadonlyMap<string, number> = REVISIONS
): string {
  const revision = revisions.get(name);
  return `portfolio/${folder}/${name}${revision ? `-r${revision}` : ""}-${SIZE.width}.webp`;
}

/** The object key for a ticker, or null for one that isn't a plain
 *  exchange ticker (a fund ISIN, a crypto id). */
export function logoKey(symbol: string): string | null {
  return TICKER_RE.test(symbol) ? objectKey("logos", symbol) : null;
}

function logoDev(path: string, token: string): string {
  const url = new URL(`https://img.logo.dev/${path}`);
  url.searchParams.set("token", token);
  url.searchParams.set("size", "128");
  url.searchParams.set("format", "png");
  url.searchParams.set("fallback", "404");
  return url.href;
}

export const logoSource = (symbol: string, token: string) =>
  logoDev(`ticker/${encodeURIComponent(symbol)}`, token);

/** Mirror one image, returning its public URL, or null. */
async function mirrored(
  env: Env,
  key: string | null,
  source: string,
  known: ReadonlySet<string>
): Promise<string | null> {
  if (!key) return null;
  const result = await mirrorImage(env, key, source, SIZE, known);
  return result === "failed" ? null : publicUrl(env, key);
}

/** Mirror each broker's logo, by account id. */
export async function mirrorBrokers(
  env: Env,
  accounts: { id: string; name: string }[],
  known: ReadonlySet<string>
): Promise<Map<string, string | null>> {
  const entries = await Promise.all(
    accounts.map(async ({ id, name }) => {
      const domain = BROKERS[name]?.domain;
      if (!domain) return [id, null] as const;
      return [
        id,
        await mirrored(
          env,
          objectKey("brokers", domain),
          logoDev(encodeURIComponent(domain), env.LOGO_DEV_TOKEN),
          known
        ),
      ] as const;
    })
  );
  return new Map(entries);
}

/** Mirror each ticker's logo, returning its public URL, or null. */
export async function mirrorLogos(
  env: Env,
  symbols: string[],
  known: ReadonlySet<string>
): Promise<Map<string, string | null>> {
  const entries = await Promise.all(
    symbols.map(
      async (symbol) =>
        [
          symbol,
          await mirrored(env, logoKey(symbol), logoSource(symbol, env.LOGO_DEV_TOKEN), known),
        ] as const
    )
  );
  return new Map(entries);
}
