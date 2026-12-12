import { readFileSync, writeFileSync } from "node:fs";
import { ensureStarterConfig, STARTER_CONFIG } from "./config.js";

/**
 * In-place edits of the user's config.json for the interactive panel. Every
 * function preserves unknown fields (including the `_help` comment) and only
 * touches the plugin's OWN rule arrays — rules seeded from ~/.claude/settings.json
 * live elsewhere and are never written here.
 */

export type RuleList = "allow" | "deny" | "ask";
type RawConfig = Record<string, unknown> & {
  allow?: string[];
  deny?: string[];
  ask?: string[];
};

/** Read config.json (creating the starter file first if absent) as a mutable object. */
export function loadRaw(path: string): RawConfig {
  ensureStarterConfig(path);
  try {
    const obj = JSON.parse(readFileSync(path, "utf8")) as RawConfig;
    return obj && typeof obj === "object" ? obj : { ...STARTER_CONFIG };
  } catch {
    return { ...STARTER_CONFIG };
  }
}

function save(path: string, obj: RawConfig): void {
  writeFileSync(path, JSON.stringify(obj, null, 2) + "\n");
}

function asStrings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

/** The plugin's own rules (not the seeded ones). */
export function ownRules(path: string): Record<RuleList, string[]> {
  const o = loadRaw(path);
  return { allow: asStrings(o.allow), deny: asStrings(o.deny), ask: asStrings(o.ask) };
}

/**
 * Add `rule` to one list and remove it from the other two (a rule can only mean
 * one thing). Returns whether the file changed.
 */
export function addRule(path: string, list: RuleList, rule: string): boolean {
  const r = rule.trim();
  if (!r) return false;
  const o = loadRaw(path);
  const lists: RuleList[] = ["allow", "deny", "ask"];
  let changed = false;
  for (const name of lists) {
    const cur = asStrings(o[name]);
    const next = name === list ? (cur.includes(r) ? cur : [...cur, r]) : cur.filter((x) => x !== r);
    if (next.length !== cur.length || (name === list && !cur.includes(r))) changed = true;
    o[name] = next;
  }
  if (changed) save(path, o);
  return changed;
}

/** Remove `rule` from every own list. Returns how many lists it was removed from. */
export function removeRule(path: string, rule: string): number {
  const r = rule.trim();
  const o = loadRaw(path);
  let removed = 0;
  for (const name of ["allow", "deny", "ask"] as RuleList[]) {
    const cur = asStrings(o[name]);
    const next = cur.filter((x) => x !== r);
    if (next.length !== cur.length) removed += cur.length - next.length;
    o[name] = next;
  }
  if (removed) save(path, o);
  return removed;
}

/** Set a scalar config flag (e.g. acceptRecommended, defaultDecision). */
export function setFlag(path: string, key: string, value: unknown): void {
  const o = loadRaw(path);
  o[key] = value as never;
  save(path, o);
}
