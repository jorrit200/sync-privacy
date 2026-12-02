// Run by `npm version <x.y.z>`: copies the new version into manifest.json and
// records its minAppVersion in versions.json, so all three stay in step.

import { readFileSync, writeFileSync } from "node:fs";

const version = process.env.npm_package_version;
if (!version) throw new Error("run through npm version");

const manifest = JSON.parse(readFileSync("manifest.json", "utf8")) as { version: string; minAppVersion: string };
manifest.version = version;
writeFileSync("manifest.json", JSON.stringify(manifest, null, 2) + "\n");

let versions: Record<string, string> = {};
try {
  versions = JSON.parse(readFileSync("versions.json", "utf8")) as Record<string, string>;
} catch {
  // First release: no versions.json yet.
}
versions[version] = manifest.minAppVersion;
writeFileSync("versions.json", JSON.stringify(versions, null, 2) + "\n");
