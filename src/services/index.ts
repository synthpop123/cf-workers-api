/**
 * Every service, in the order /health lists them. Adding one is a
 * directory under src/services/ that default-exports a `Service`, plus a
 * line here — and a job in src/schedule.ts if its view polls an upstream.
 */

import type { Service } from "../lib/service";
import flights from "./flights";
import homelab from "./homelab";
import memos from "./memos";
import movies from "./movies";
import music from "./music";
import now from "./now";
import portfolio from "./portfolio";
import switchPlay from "./switch";
import tokens from "./tokens";
import whoop from "./whoop";

export const SERVICES = [
  tokens,
  switchPlay,
  flights,
  music,
  movies,
  memos,
  portfolio,
  now,
  homelab,
  whoop,
] as const satisfies readonly Service[];

export { flights, homelab, memos, movies, music, now, portfolio, switchPlay, tokens, whoop };
