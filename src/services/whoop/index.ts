/**
 * whoop — one person's WHOOP health data, kept whole in D1 (`WHOOP_DB`) and
 * read back through an API behind a key. The public view is a small part of
 * it (site.ts).
 *
 *   POST /whoop/connect    keyed; answers with the link that authorizes this
 *                          Worker with WHOOP
 *   GET  /whoop/callback   where WHOOP returns from it
 *   POST /whoop/webhook    WHOOP saying a record changed, signed
 *   GET  /whoop/api/*      keyed reads (api.ts)
 */

import { json } from "../../lib/http";
import { isNumber, isRecord, textOrNull } from "../../lib/narrow";
import type { Handler, Route } from "../../lib/router";
import type { Service } from "../../lib/service";
import { apiRoutes, keyed } from "./api";
import { authorizeUrl, exchangeCode, Whoop } from "./client";
import { whoopSite } from "./site";
import { connect, enqueue, issueState, lastPoll, redeemState } from "./store";

const startConnect = keyed(async (_request, env) =>
  json({ url: authorizeUrl(env, await issueState(env.WHOOP_DB)) }, 200, {
    "Cache-Control": "no-store",
  })
);

/** Read by a person, in the browser tab they authorized in. */
const page = (text: string, status: number) =>
  new Response(text, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });

const finishConnect: Handler = async (request, env) => {
  const query = new URL(request.url).searchParams;
  if (!(await redeemState(env.WHOOP_DB, query.get("state") ?? ""))) {
    return page("This link has expired or was already used. Ask for a new one.", 400);
  }
  const code = query.get("code");
  if (!code) return page("WHOOP was not authorized.", 400);
  const tokens = await exchangeCode(env, code);
  const profile = await new Whoop(tokens.access, 1).profile();
  return (await connect(env.WHOOP_DB, profile, tokens))
    ? page("WHOOP is connected. Your history starts loading within five minutes.", 200)
    : page("Another WHOOP account is already connected.", 403);
};

/** base64(HMAC-SHA256(timestamp + body, client secret)), WHOOP's scheme.
 *  A replay is harmless: it only has a record read again. */
async function isSigned(request: Request, body: string, secret: string): Promise<boolean> {
  const signature = request.headers.get("X-WHOOP-Signature");
  const timestamp = request.headers.get("X-WHOOP-Signature-Timestamp");
  if (!signature || !timestamp || !secret) return false;
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(signature), (char) => char.charCodeAt(0));
  } catch {
    return false;
  }
  const encoder = new TextEncoder();
  const algorithm = { name: "HMAC", hash: "SHA-256" };
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), algorithm, false, [
    "verify",
  ]);
  return crypto.subtle.verify("HMAC", key, bytes, encoder.encode(timestamp + body));
}

const EVENT_RE = /^(workout|sleep|recovery)\.(updated|deleted)$/;

/** Queue the event for the next heartbeat. WHOOP retries anything but a
 *  2xx, so an event this Worker has no use for is accepted too. */
const receiveEvent: Handler = async (request, env) => {
  const text = await request.text();
  if (!(await isSigned(request, text, env.WHOOP_CLIENT_SECRET))) {
    return json({ error: "Unauthorized" }, 401);
  }
  const event: unknown = JSON.parse(text);
  const type = isRecord(event) ? textOrNull(event.type) : null;
  const id = isRecord(event) ? textOrNull(event.id) : null;
  if (isRecord(event) && isNumber(event.user_id) && id && type && EVENT_RE.test(type)) {
    await enqueue(env.WHOOP_DB, event.user_id, type, id);
  }
  return new Response(null, { status: 204 });
};

const routes: Route[] = [
  ["POST /whoop/connect", startConnect],
  ["GET /whoop/callback", finishConnect],
  ["POST /whoop/webhook", receiveEvent],
  ...apiRoutes,
];

export default {
  name: "whoop",
  site: whoopSite,
  routes,
  syncedAt: (env) => lastPoll(env.WHOOP_DB),
} satisfies Service;

export { syncWhoop } from "./sync";
