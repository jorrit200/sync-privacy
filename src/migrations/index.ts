// Every settings migration, in order. A new one gets its own file and test,
// and the next version number.

import type { LocalStore } from "../settings.ts";
import localAddVersion from "./local-1-add-version.ts";
import type { Migration } from "./migration.ts";
import syncedAddVersion from "./synced-1-add-version.ts";

/** Migrations of the synced settings (`data.json`). */
export const SYNCED_MIGRATIONS: readonly Migration<Record<string, unknown>>[] = [syncedAddVersion];

/** Migrations of the per-device settings in local storage. */
export const LOCAL_MIGRATIONS: readonly Migration<LocalStore>[] = [localAddVersion];
