/**
 * Cross-time-zone determinism probe.
 *
 * Spawns one child process per time zone. Each child renders the board and
 * prints a hash of every cell assignment plus the export bytes; the parent
 * asserts all hashes are byte-identical, proving the early-morning cell drift
 * described in the incident cannot happen.
 *
 * Run with: node --experimental-strip-types schedule/tz.determinism.ts
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createBoard, exportBoard } from "./board.ts";

const TIME_ZONES = [
  "UTC",
  "Asia/Shanghai",
  "America/New_York",
  "America/Los_Angeles",
];

function fingerprint(): string {
  const board = createBoard();
  const hash = createHash("sha256");
  hash.update(Buffer.from(board.monthSegmentOfCell));
  hash.update(Buffer.from(board.mondayBucketOfCell));
  hash.update(Buffer.from(board.sundayBucketOfCell));
  hash.update(exportBoard(board));
  return hash.digest("hex");
}

function main(): void {
  if (process.env.SCHEDULE_TZ_CHILD === "1") {
    process.stdout.write(fingerprint());
    return;
  }

  const self = fileURLToPath(import.meta.url);
  const fingerprints = new Map<string, string[]>();

  for (const timeZone of TIME_ZONES) {
    const result = spawnSync(
      process.execPath,
      ["--experimental-strip-types", self],
      {
        env: { ...process.env, TZ: timeZone, SCHEDULE_TZ_CHILD: "1" },
        encoding: "utf8",
      },
    );
    if (result.status !== 0) {
      console.error(`child in ${timeZone} failed:`, result.stderr);
      process.exitCode = 1;
      return;
    }
    const digest = result.stdout.trim();
    const zones = fingerprints.get(digest) ?? [];
    zones.push(timeZone);
    fingerprints.set(digest, zones);
  }

  for (const [digest, zones] of fingerprints) {
    console.log(`${digest}  ${zones.join(", ")}`);
  }

  if (fingerprints.size !== 1) {
    console.error(
      "\nDETERMINISM FAILURE: time zones produced different boards",
    );
    process.exitCode = 1;
  } else {
    console.log("\nAll time zones produced byte-identical boards and exports.");
  }
}

main();
