/**
 * A manifest lists, per tracked tag, the notes that carry it on one device.
 *
 * Stored as a markdown note holding one fenced `sync-privacy` block, so
 * Obsidian indexes neither the tags nor the paths in it. Paths are base64url
 * of their UTF-8 bytes: unreadable at a glance, not secret.
 */

export const MANIFEST_VERSION = 1;
const FENCE = "```sync-privacy";

/** tag -> set of note paths */
export type Entries = Map<string, Set<string>>;

export function encodePath(path: string): string {
  const bytes = new TextEncoder().encode(path);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodePath(encoded: string): string {
  const b64 = encoded.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

export function serialize(entries: Entries, device: string): string {
  const lines = [
    "This note is maintained by the sync-privacy plugin. Don't edit it.",
    "",
    FENCE,
    `v${MANIFEST_VERSION} ${encodePath(device)}`,
  ];
  for (const tag of [...entries.keys()].sort()) {
    const paths = entries.get(tag)!;
    if (paths.size === 0) continue;
    lines.push("#" + tag);
    lines.push(...[...paths].map(encodePath).sort());
  }
  lines.push("```", "");
  return lines.join("\n");
}

/** Parses a manifest. Returns null when it isn't a readable manifest of this version. */
export function parse(text: string): Entries | null {
  const start = text.indexOf(FENCE + "\n");
  if (start < 0) return null;
  const end = text.indexOf("\n```", start + FENCE.length);
  if (end < 0) return null;
  const lines = text.slice(start + FENCE.length + 1, end).split("\n");
  if (!new RegExp(`^v${MANIFEST_VERSION}( |$)`).test(lines[0] ?? "")) return null;
  const entries: Entries = new Map();
  let current: Set<string> | null = null;
  for (const line of lines.slice(1)) {
    if (!line) continue;
    if (line.startsWith("#")) {
      const tag = line.slice(1);
      if (!tag) return null;
      current = entries.get(tag) ?? new Set();
      entries.set(tag, current);
      continue;
    }
    if (!current || !/^[A-Za-z0-9_-]+$/.test(line)) return null;
    try {
      current.add(decodePath(line));
    } catch {
      return null;
    }
  }
  return entries;
}

export function entriesToJSON(e: Entries): Record<string, string[]> {
  const o: Record<string, string[]> = {};
  for (const [t, p] of e) o[t] = [...p].sort();
  return o;
}

export function entriesFromJSON(o: unknown): Entries {
  const e: Entries = new Map();
  if (o && typeof o === "object")
    for (const [t, p] of Object.entries(o)) if (Array.isArray(p)) e.set(t, new Set(p.filter((x) => typeof x === "string")));
  return e;
}
