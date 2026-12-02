/** Tag handling shared by the manifest writer and the block list. */

/** Lowercase, without a leading '#', trimmed. Empty strings are dropped by callers. */
export function normalizeTag(tag: string): string {
  return tag.trim().replace(/^#+/, "").toLowerCase();
}

export function normalizeTags(tags: Iterable<string>): string[] {
  const out = new Set<string>();
  for (const t of tags) {
    const n = normalizeTag(t);
    if (n) out.add(n);
  }
  return [...out].sort();
}

/** True when `tag` is `tracked` or nested under it (`tracked/sub`). Both normalized. */
export function carries(tag: string, tracked: string): boolean {
  return tag === tracked || tag.startsWith(tracked + "/");
}

export interface MetadataLike {
  frontmatter?: { tags?: unknown; tag?: unknown } | null;
  tags?: { tag: string }[] | null;
}

/** All tags of a note as Obsidian's metadata cache reports them, normalized. */
export function tagsOf(cache: MetadataLike | null | undefined): string[] {
  if (!cache) return [];
  const raw: string[] = [];
  const fm = cache.frontmatter;
  for (const v of [fm?.tags, fm?.tag]) {
    if (typeof v === "string") raw.push(...v.split(/[,\s]+/));
    else if (Array.isArray(v)) for (const t of v) if (typeof t === "string") raw.push(t);
  }
  for (const t of cache.tags ?? []) raw.push(t.tag);
  return normalizeTags(raw);
}

/** The tracked tags a note carries, given its tags and the tracked list (both normalized). */
export function trackedTagsOf(tags: string[], tracked: string[]): string[] {
  return tracked.filter((t) => tags.some((tag) => carries(tag, t)));
}
