# homelab

- **Keep `systems` and `containers` as two requests, not `containers?expand=system`**: a down host has no fresh container records and would disappear instead of showing `down`.
- **Write policy (`refreshHomelab`)**: `stateOf` must exclude volatile metrics (and container status strings like `Up 3 minutes`) so the 5-min poll does not burn 288 KV writes/day; round shipped metrics.
- **Container linger**: Beszel keeps removed containers for 10 minutes; keep only records within `ROUND_MS` of each host's newest record.
- **Redaction**: drop hostnames, kernel, images, ports, status text; reject unknown `DockerHealth` enum values outside `0..3`.
