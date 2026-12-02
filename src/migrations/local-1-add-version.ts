import type { LocalStore } from "../settings.ts";
import type { Migration } from "./migration.ts";

/**
 * Version 0 is the unversioned first set of keys: `deviceId`, `blockList`,
 * `protectLocal`, `userPaused` and `manifests`, each prefixed `sync-privacy:`.
 * Version 1 keeps them where they are and adds `sync-privacy:version`.
 */
const addVersion: Migration<LocalStore> = {
  to: 1,
  description: "add a version to the per-device settings",
  migrate: () => {},
};
export default addVersion;
