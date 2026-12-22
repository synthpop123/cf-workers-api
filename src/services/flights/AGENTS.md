# flights · music · movies

- **Flights privacy**: ship the map (airports, merged bidirectional routes, tallies, totals, last flight day/airports), never individual flights, flight numbers, times, PNRs, seats, gates, registrations, or passenger ids.
- **Artwork**: `music` links self-hosted Koito covers directly; `movies` mirrors Letterboxd posters into R2 (keyed with Letterboxd's `v` hash).
- **Movies**: diary entries only (`letterboxd:watchedDate`), sorted by watched date (not log date).
- `LISTENS` and `FILMS` are part of the contract with the homepage: changing either needs a `SITE_VERSION` bump, though no type or test notices.
