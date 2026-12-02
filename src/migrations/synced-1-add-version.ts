import type { Migration } from "./migration.ts";

/** Version 0 is the unversioned first shape, `{trackedTags}`. Version 1 is the same plus `version`. */
const addVersion: Migration<Record<string, unknown>> = {
  to: 1,
  description: "add a version to the synced settings",
  migrate: () => {},
};
export default addVersion;
