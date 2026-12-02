/**
 * A settings migration: turns data of version `to - 1` into version `to`.
 * Migrations keep the meaning of the settings, and keep keys they don't know.
 */
export interface Migration<T> {
  to: number;
  description: string;
  /** Changes `data` in place. The runner sets the version afterwards. */
  migrate(data: T): void;
}

/**
 * The version stored in settings: 0 when missing (the unversioned first
 * shape), null when it isn't a version this code can read.
 */
export function versionOf(v: unknown): number | null {
  if (v === undefined || v === null) return 0;
  return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null;
}

/** Applies, in order, every migration newer than `from`, setting the version after each. */
export function runMigrations<T>(data: T, from: number, migrations: readonly Migration<T>[], setVersion: (data: T, version: number) => void): void {
  for (const m of migrations) {
    if (m.to <= from) continue;
    m.migrate(data);
    setVersion(data, m.to);
  }
}
