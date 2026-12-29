import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

/**
 * Graph-backed filters (phase 2 of the biography source graph).
 *
 * The family/ points carry the source graph's facts as payload fields (written by
 * scripts/markdown-rag/apply-graph-payload.py): people, people_possible, places, orgs,
 * themes, years, source_type, cited_by_books ... This module turns the optional search
 * arguments into Qdrant conditions. Names are resolved through the graph's own alias
 * roster (alias-map.json, exported by that script next to the graph database), so
 * "Mamie" and "Betty" filter identically. With NO graph argument nothing here runs and
 * the query is byte-identical to before.
 */
export interface GraphArgs {
  people?: string[];
  places?: string[];
  orgs?: string[];
  themes?: string[];
  years?: number[];
  date_from?: string | number;
  date_to?: string | number;
  source_types?: string[];
  source_classes?: string[];
  books?: string[];
}

type Cond = Record<string, unknown>;
interface AliasMap {
  entities: Record<string, Array<[string, string]>>;
  ambiguous: Record<string, Array<[string, string]>>;
}

let cached: AliasMap | null | undefined;
function aliasMap(): AliasMap | null {
  if (cached !== undefined) return cached;
  const candidates = [
    process.env.BIOGRAPHY_GRAPH_ALIAS_MAP,
    process.env.BIOGRAPHY_GRAPH_DB ? join(process.env.BIOGRAPHY_GRAPH_DB, "..", "alias-map.json") : undefined,
    process.env.DATA_REPO ? join(process.env.DATA_REPO, "family/dist/source-graph/alias-map.json") : undefined,
  ].filter((p): p is string => !!p);
  for (const p of candidates) {
    try {
      if (existsSync(p)) {
        cached = JSON.parse(readFileSync(p, "utf8")) as AliasMap;
        return cached;
      }
    } catch { /* try the next */ }
  }
  cached = null;
  return cached;
}

export interface Resolution { asked: string; names: string[]; ambiguous: boolean; note?: string }

/** Names for one asked value of `kind`, through the alias roster; unknown values pass through verbatim. */
export function resolveName(kind: "person" | "place" | "org" | "theme", asked: string): Resolution {
  const q = asked.trim().toLowerCase();
  const m = aliasMap();
  if (kind === "theme") return { asked, names: [asked.trim()], ambiguous: false };
  if (!m) return { asked, names: [asked.trim()], ambiguous: false, note: "alias roster not found: matched literally" };
  const hit = (m.entities[q] ?? []).filter(([k]) => k === kind).map(([, n]) => n);
  const amb = (m.ambiguous[q] ?? []).filter(([k]) => k === kind).map(([, n]) => n);
  if (hit.length > 0 && amb.length === 0) return { asked, names: [...new Set(hit)], ambiguous: false };
  if (amb.length > 0) {
    return { asked, names: [...new Set([...hit, ...amb])], ambiguous: true,
      note: `"${asked}" is an ambiguous name: matching any declared candidate (${[...new Set([...hit, ...amb])].join(", ")}), including bare-name mentions` };
  }
  return { asked, names: [asked.trim()], ambiguous: false, note: `"${asked}" is not in the alias roster: matched literally` };
}

export function hasGraphArgs(a: GraphArgs): boolean {
  return !!(a.people?.length || a.places?.length || a.orgs?.length || a.themes?.length || a.years?.length ||
    a.date_from !== undefined || a.date_to !== undefined || a.source_types?.length || a.source_classes?.length ||
    a.books?.length);
}

const anyOf = (key: string, values: string[]): Cond => ({ key, match: { any: values } });
const yearOf = (v: string | number): number => Number(String(v).slice(0, 4));

/** Qdrant `must` conditions for the graph arguments, plus notes about how names were resolved. */
export function buildGraphConditions(a: GraphArgs): { must: Cond[]; notes: string[] } {
  const must: Cond[] = [];
  const notes: string[] = [];
  // Every asked name must match (AND across names); the alternatives of one ambiguous/aliased name are OR.
  for (const asked of a.people ?? []) {
    const r = resolveName("person", asked);
    if (r.note) notes.push(r.note);
    must.push(r.ambiguous
      ? { should: [anyOf("people", r.names), anyOf("people_possible", r.names)] }
      : anyOf("people", r.names));
  }
  for (const [arg, kind, key] of [[a.places, "place", "places"], [a.orgs, "org", "orgs"]] as const) {
    for (const asked of arg ?? []) {
      const r = resolveName(kind, asked);
      if (r.note) notes.push(r.note);
      must.push(anyOf(key, r.names));
    }
  }
  for (const t of a.themes ?? []) must.push(anyOf("themes", [t.trim()]));
  if (a.source_types?.length) must.push(anyOf("source_type", a.source_types));
  if (a.source_classes?.length) must.push(anyOf("source_class", a.source_classes));
  if (a.books?.length) must.push({ should: [anyOf("cited_by_books", a.books), anyOf("book", a.books)] });
  if (a.years?.length) must.push({ key: "years", match: { any: a.years } });
  if (a.date_from !== undefined || a.date_to !== undefined) {
    const range: Record<string, number> = {};
    if (a.date_from !== undefined) range.gte = yearOf(a.date_from);
    if (a.date_to !== undefined) range.lte = yearOf(a.date_to);
    must.push({ key: "years", range });
  }
  return { must, notes };
}
