# Running tokens reporters

Each tracked machine runs the [`tokens`](https://github.com/missuo/tokens) CLI as a long-lived `tokens serve` daemon submitting local logs every `TOKENS_SUBMIT_INTERVAL` minutes. Exactly one machine also runs the three quota collectors.

## Point the CLI here

```sh
tokens login --token "$TOKENS_API_TOKEN"     # stored in ~/.config/tokens/credentials.json
export TOKENS_API_URL=https://api.lkwplus.com/tokens
```

Include `/tokens` in `TOKENS_API_URL` (the CLI appends `/api/submit`). Keep the bearer token in `~/.config/tokens/credentials.json`, never in unit files or plists. Display name comes from `TOKENS_DEVICE_NAME` or `~/.config/tokens/device.json`.

Check the fleet:

```sh
curl -s https://api.lkwplus.com/tokens/site \
  | jq -r '.devices[] | "\(.name)\t\(.cliVersion)\t\(.lastSeen/1000 | strflocaltime("%F %R"))"'
```

## macOS — LaunchAgent

Install [`scripts/tokens/tokens-serve.plist`](../scripts/tokens/tokens-serve.plist):

```sh
cp scripts/tokens/tokens-serve.plist ~/Library/LaunchAgents/
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/tokens-serve.plist
launchctl print gui/$(id -u)/tokens-serve       # state = running
```

- Points at `/opt/homebrew/opt/tokens/bin/tokens` so Homebrew upgrades need no plist edit.
- **Do not also run `brew services`**: it spawns a duplicate reporter even when `brew services list` shows `none`.
- Wait for the Homebrew tap instead of dropping binaries into the Cellar (overwritten on next `brew upgrade`).

## Linux — systemd user unit

Install [`scripts/tokens/tokens-serve.service`](../scripts/tokens/tokens-serve.service):

```sh
install -Dm644 scripts/tokens/tokens-serve.service -t ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now tokens-serve.service
loginctl enable-linger "$USER"                  # required on headless servers
```

Running `systemctl --user` via `su - user -c ...` from root requires `XDG_RUNTIME_DIR=/run/user/<uid>` (otherwise it fails with a bus error).

## After upgrading the CLI, restart `serve`

Replacing the binary unlinks the inode the running `serve` process holds. On Linux `serve` re-execs `/proc/self/exe` per submit, failing every submit with `os error 2` while staying `active (running)`; on the dashboard the stale `cliVersion` is the symptom.

```sh
launchctl bootout gui/$(id -u)/tokens-serve         # macOS: reload, NOT kickstart -k
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/tokens-serve.plist
systemctl --user restart tokens-serve.service       # Linux (UbuntuPC unit is tokens.service)
```

On macOS `kickstart -k` fails with `OS_REASON_CODESIGNING` due to ad-hoc signing constraints until the LaunchAgent is reloaded. Quota timers re-exec per run and pick up new binaries automatically. Use `systemctl --user list-units --all "*token*"` (`list-timers` omits services).

## Cursor: single machine + 3h timer

1. **Report Cursor from one machine only.** Cursor has no local log; each submit caches the whole account in `<config>/cursor-cache/usage.json`. Two logged-in machines double-count under two `device_id`s, and `cursor logout` leaves stale `usage.json` replaying — delete `<config>/cursor-cache/` to stop it. Verify no duplicates in D1:
   ```sh
   npx wrangler d1 execute tokens-usage --remote --command \
     "SELECT date, COUNT(DISTINCT device_id) AS devices FROM daily_usage
      WHERE client = 'cursor' GROUP BY date HAVING devices > 1"
   ```
2. **Sync Cursor on a 3h timer, not inside `serve`.** Implicit sync inside `serve` has a hard-coded 15 s total budget that times out once history grows (~6,000+ events), silently replaying stale cache. Run `serve` with `TOKENS_CONFIG_DIR=~/.config/tokens-serve` (symlinks to `~/.config/tokens` **excluding** `cursor-credentials.json`) and run explicit `tokens cursor sync` (120 s budget) via `tokens-cursor-sync.timer`:
   ```sh
   A=~/.config/tokens S=~/.config/tokens-serve
   install -d -m700 "$S"
   for f in credentials.json device.json settings.json cursor-cache cache; do ln -sfn "$A/$f" "$S/$f"; done
   TOKENS_CONFIG_DIR="$S" tokens status          # same device id
   TOKENS_CONFIG_DIR="$S" tokens cursor status   # "No saved Cursor accounts."

   install -Dm644 scripts/tokens/tokens-serve-no-cursor-sync.conf \
     ~/.config/systemd/user/tokens-serve.service.d/no-cursor-sync.conf
   install -Dm644 scripts/tokens/tokens-cursor-sync.{service,timer} -t ~/.config/systemd/user/
   systemctl --user daemon-reload
   systemctl --user enable --now tokens-cursor-sync.timer
   systemctl --user restart tokens-serve.service
   ```
   Units default to `~/.local/bin/tokens` (OracleARM uses `/usr/local/bin/tokens`). Always run `tokens cursor login` **without** the `TOKENS_CONFIG_DIR` override.

## Quota collectors

Run on **one** machine holding the Codex/Claude/OpenCode credentials (every 30 min → `POST /tokens/quota/{codex,claude,opencode}`):

```sh
install -Dm755 scripts/tokens/report-codex-quota.sh ~/.local/bin/report-codex-quota.sh
install -Dm755 scripts/tokens/report-claude-quota.py ~/.local/bin/report-claude-quota.py
install -Dm755 scripts/tokens/report-opencode-quota.sh ~/.local/bin/report-opencode-quota.sh
install -Dm644 scripts/tokens/tokens-quota-*.{service,timer} -t ~/.config/systemd/user/
install -m600 /dev/stdin ~/.config/tokens/opencode-api-key
systemctl --user daemon-reload
systemctl --user enable --now tokens-quota-{codex,claude,opencode}.timer
```

| Plan | Collector | Source |
|---|---|---|
| Codex | `report-codex-quota.sh` | `tokens codex status --json` (`~/.codex/auth.json`) |
| Claude | `report-claude-quota.py` | `api.anthropic.com/api/oauth/usage` (`~/.claude/.credentials.json`) |
| OpenCode Go | `report-opencode-quota.sh` | `opencode.ai/zen/go/v1/usage` (`~/.config/tokens/opencode-api-key`) |

- **OpenCode key spends the plan** (full inference key): keep mode `0600` and pass via curl header file, never argv.
- **Claude OAuth refresh rotates the refresh token on every exchange**: `report-claude-quota.py` refreshes only within 10 min of expiry, atomically replaces `~/.claude/.credentials.json` (`fsync` + `os.replace`, `0600`) *before* use, and preserves all other Claude Code fields. If the timer stops for >30 days, log in to Claude Code on that host again.
