/**
 * The WHOOP developer API (v2) and the OAuth exchange that opens it.
 * https://developer.whoop.com/api
 */

import { fetchUpstream } from "../../lib/http";
import { isNumber, isRecord, narrowRows, textOrNull } from "../../lib/narrow";

const ORIGIN = "https://api.prod.whoop.com";
const TOKEN_URL = `${ORIGIN}/oauth/oauth2/token`;

/** Must be registered, exactly so, on the app in WHOOP's dashboard. */
const REDIRECT_URI = "https://api.lkwplus.com/whoop/callback";

/** Everything WHOOP offers; `offline` is what earns a refresh token. */
const SCOPE =
  "offline read:recovery read:cycles read:sleep read:workout read:profile read:body_measurement";

/** The most records WHOOP puts on a page. */
const PAGE_SIZE = 25;

export type Json = Record<string, unknown>;

/** What is kept, by table: where WHOOP lists it and what names a record. */
export const COLLECTIONS = {
  cycles: { path: "/v2/cycle", key: "id" },
  recoveries: { path: "/v2/recovery", key: "cycle_id" },
  sleeps: { path: "/v2/activity/sleep", key: "id" },
  workouts: { path: "/v2/activity/workout", key: "id" },
} as const;

export type Collection = keyof typeof COLLECTIONS;
export const COLLECTION_NAMES = Object.keys(COLLECTIONS) as Collection[];

export interface Tokens {
  access: string;
  refresh: string;
  /** Epoch ms. */
  expiresAt: number;
}

export interface Page {
  records: Json[];
  nextToken: string | null;
}

export class WhoopError extends Error {
  constructor(
    what: string,
    readonly status: number
  ) {
    super(`WHOOP ${what} answered ${status}`);
  }
}

export function authorizeUrl(env: Env, state: string): string {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: env.WHOOP_CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    scope: SCOPE,
    state,
  });
  return `${ORIGIN}/oauth/oauth2/auth?${query}`;
}

async function requestTokens(env: Env, grant: Record<string, string>): Promise<Tokens> {
  const response = await fetchUpstream(TOKEN_URL, {
    method: "POST",
    body: new URLSearchParams({
      ...grant,
      client_id: env.WHOOP_CLIENT_ID,
      client_secret: env.WHOOP_CLIENT_SECRET,
    }),
  });
  if (!response.ok) throw new WhoopError(`token (${grant.grant_type})`, response.status);
  const body: unknown = await response.json();
  const access = isRecord(body) ? textOrNull(body.access_token) : null;
  const refresh = isRecord(body) ? textOrNull(body.refresh_token) : null;
  if (!isRecord(body) || !access || !refresh || !isNumber(body.expires_in)) {
    throw new Error("WHOOP token answer lacks a token or its expiry");
  }
  return { access, refresh, expiresAt: Date.now() + body.expires_in * 1000 };
}

export const exchangeCode = (env: Env, code: string) =>
  requestTokens(env, { grant_type: "authorization_code", code, redirect_uri: REDIRECT_URI });

/** Spends `refresh`: the tokens this answers with must be stored. */
export const refreshTokens = (env: Env, refresh: string) =>
  requestTokens(env, { grant_type: "refresh_token", refresh_token: refresh, scope: "offline" });

const narrowRecord =
  (collection: Collection) =>
  (record: unknown): Json | null => {
    if (!isRecord(record)) return null;
    const { [COLLECTIONS[collection].key]: key, start, end, sleep_id: sleep } = record;
    const dated =
      collection === "recoveries"
        ? textOrNull(sleep)
        : textOrNull(start) && (collection !== "sleeps" || textOrNull(end));
    return (isNumber(key) || textOrNull(key)) && dated ? record : null;
  };

/** Reads as one member, for at most `budget` requests. */
export class Whoop {
  constructor(
    private readonly accessToken: string,
    private budget: number
  ) {}

  get remaining(): number {
    return this.budget;
  }

  private async read(path: string): Promise<unknown> {
    if (this.budget <= 0) throw new Error("WHOOP request budget spent");
    this.budget -= 1;
    const response = await fetchUpstream(`${ORIGIN}/developer${path}`, {
      headers: { Authorization: `Bearer ${this.accessToken}` },
    });
    if (!response.ok) throw new WhoopError(path.split("?")[0], response.status);
    return response.json();
  }

  private async readRecord(path: string): Promise<Json> {
    const body = await this.read(path);
    if (!isRecord(body)) throw new Error(`WHOOP ${path} is not an object`);
    return body;
  }

  /** A page of a collection, newest first. */
  async page(collection: Collection, nextToken: string | null = null): Promise<Page> {
    const query = new URLSearchParams({ limit: String(PAGE_SIZE) });
    if (nextToken) query.set("nextToken", nextToken);
    const body = await this.readRecord(`${COLLECTIONS[collection].path}?${query}`);
    if (!Array.isArray(body.records)) throw new Error(`WHOOP ${collection} has no records`);
    return {
      records: narrowRows(`WHOOP ${collection}`, body.records, narrowRecord(collection)),
      nextToken: textOrNull(body.next_token),
    };
  }

  /** One sleep or workout; null once WHOOP no longer has it. */
  async one(collection: "sleeps" | "workouts", id: string): Promise<Json | null> {
    return this.find(collection, `${COLLECTIONS[collection].path}/${encodeURIComponent(id)}`);
  }

  async recoveryOf(cycleId: number): Promise<Json | null> {
    return this.find("recoveries", `/v2/cycle/${cycleId}/recovery`);
  }

  private async find(collection: Collection, path: string): Promise<Json | null> {
    try {
      return narrowRows(`WHOOP ${path}`, [await this.read(path)], narrowRecord(collection))[0];
    } catch (error) {
      if (error instanceof WhoopError && error.status === 404) return null;
      throw error;
    }
  }

  async profile(): Promise<Json & { user_id: number }> {
    const { user_id: userId, ...rest } = await this.readRecord("/v2/user/profile/basic");
    if (!isNumber(userId)) throw new Error("WHOOP profile has no user_id");
    return { user_id: userId, ...rest };
  }

  body(): Promise<Json> {
    return this.readRecord("/v2/user/measurement/body");
  }
}
