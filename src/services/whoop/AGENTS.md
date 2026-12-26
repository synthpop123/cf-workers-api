# whoop

- **One reader**: a refresh token works once, and WHOOP can end the authorization when one is spent twice. So only `syncWhoop` (the heartbeat) uses the stored tokens, under the lease in `connection`; the webhook just queues. Never refresh by hand with the production token.
- **Lost authorization** (`WHOOP token (refresh_token) answered 400` in the logs): `POST /whoop/connect` with the key, open the `url` it answers with, authorize. That also reads the whole history again. Only the first account ever connected is accepted.
- **Webhooks cover sleep, recovery and workout only.** Cycles, profile and body measurements have no events and are polled. A recovery's event carries its sleep's id.
- **WHOOP limits**: 100 requests a minute, 10,000 a day; pages hold 25. The tighter budget is this Worker's own (`REQUESTS_PER_SYNC`): the heartbeat's jobs share 50 subrequests.
- **`raw` is WHOOP's record as sent**, so a new field needs no migration. The keyed API passes it on whole, which only the key makes acceptable: nothing from `raw` goes into a public view except field by field.
- **A day is the day its owner woke up**: a cycle opens at sleep onset, often before midnight. The `days` view in the migration is the one definition.
- **The public view** (`site.ts`) is what its owner chose to show: recovery, strain and lengths of sleep. Anything more needs their say first.
- **Private**: the profile (name, email), height, weight and exact sleep times never leave the keyed API; the profile does not even reach that.
- When a keyed route or a field of `/whoop/api/days` changes, `openapi.ts` changes with it (tested): assistants learn the API from it.
