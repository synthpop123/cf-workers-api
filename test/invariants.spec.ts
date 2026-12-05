/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import devVarsExample from "../.dev.vars.example?raw";
import pkg from "../package.json";
import wranglerConfig from "../wrangler.jsonc?raw";

const SOURCES = import.meta.glob<string>("../src/**/*.ts", {
  query: "?raw",
  import: "default",
  eager: true,
});

/** Strip line and block comments so static checks inspect executable code only. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

const files = Object.entries(SOURCES).map(([path, raw]) => ({
  path: path.replace(/^\.\.\//, ""),
  raw,
  code: stripComments(raw),
}));

describe("architecture invariants", () => {
  it("loads the source tree", () => {
    expect(files.length).toBeGreaterThan(20);
  });

  it("routes every outbound fetch through src/lib/http.ts", () => {
    const offenders = files
      .filter(({ path, code }) => path !== "src/lib/http.ts" && /(?<!\.)\bfetch\s*\(/.test(code))
      .map(({ path }) => path);
    expect(offenders).toEqual([]);
  });

  it("keeps KV CACHE access inside src/lib/snapshot.ts (and list in src/health.ts)", () => {
    const offenders = files
      .filter(({ path, code }) => {
        if (path === "src/lib/snapshot.ts") return false;
        if (path === "src/health.ts") return /\bCACHE\.(?!list\b)/.test(code);
        return /\bCACHE\./.test(code);
      })
      .map(({ path }) => path);
    expect(offenders).toEqual([]);
  });

  it("never uses caches.default (uninvalidatable cache tier)", () => {
    const offenders = files
      .filter(({ code }) => /\bcaches\.default\b/.test(code))
      .map(({ path }) => path);
    expect(offenders).toEqual([]);
  });

  it("keeps static CORS headers in src/lib/http.ts without reading Origin", () => {
    const corsFiles = files
      .filter(({ code }) => /Access-Control-/i.test(code))
      .map(({ path }) => path);
    expect(corsFiles).toEqual(["src/lib/http.ts"]);

    const http = files.find(({ path }) => path === "src/lib/http.ts")!;
    expect(http.code).not.toMatch(/headers\.get\(\s*["']origin["']\s*\)/i);
  });

  it("has no manual deploy script (deploys are Git-driven via Workers Builds)", () => {
    expect("deploy" in pkg.scripts).toBe(false);
  });

  it("never makes outbound HTTP calls from src/services/now/", () => {
    const offenders = files
      .filter(
        ({ path, code }) =>
          path.startsWith("src/services/now/") && /\b(fetchUpstream|fetchOk|fetch)\s*\(/.test(code)
      )
      .map(({ path }) => path);
    expect(offenders).toEqual([]);
  });

  it("keeps src/services/switch/stats.ts pure (no Env bindings or wall clock)", () => {
    const stats = files.find(({ path }) => path === "src/services/switch/stats.ts")!;
    expect(stats.code).not.toMatch(/\bEnv\b|\bDate\.now\s*\(|\bnew\s+Date\s*\(\s*\)/);
  });

  it("documents every required secret from wrangler.jsonc in .dev.vars.example", () => {
    const requiredBlock = /"required"\s*:\s*\[([\s\S]*?)\]/.exec(wranglerConfig)?.[1] ?? "";
    const required = [...requiredBlock.matchAll(/"([A-Z0-9_]+)"/g)].map((m) => m[1]);
    expect(required.length).toBeGreaterThan(0);
    const documented = new Set([...devVarsExample.matchAll(/^([A-Z0-9_]+)=/gm)].map((m) => m[1]));
    expect(required.filter((name) => !documented.has(name))).toEqual([]);
  });

  it("bumps tokens_state.generation in every tokens file that writes to TOKENS_DB", () => {
    const offenders = files
      .filter(({ path, code }) => {
        if (!path.startsWith("src/services/tokens/") || path === "src/services/tokens/state.ts") {
          return false;
        }
        const writesDb =
          /\bTOKENS_DB\b/.test(code) &&
          /\b(INSERT\s+INTO|UPDATE\s+\w+|DELETE\s+FROM)\b/i.test(code);
        if (!writesDb) return false;
        return !/\b(bump|bumpWipe)\s*\(/.test(code);
      })
      .map(({ path }) => path);
    expect(offenders).toEqual([]);
  });
});
