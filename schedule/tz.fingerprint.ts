/**
 * Prints a SHA-256 fingerprint of the rendered board plus its export.
 * Used by the time-zone determinism test, which spawns one process per TZ.
 */

import { createHash } from "node:crypto";
import { createBoard, exportBoard } from "./board.ts";

const board = createBoard();
const hash = createHash("sha256");
hash.update(Buffer.from(board.monthSegmentOfCell));
hash.update(Buffer.from(board.mondayBucketOfCell));
hash.update(Buffer.from(board.sundayBucketOfCell));
hash.update(exportBoard(board));
process.stdout.write(hash.digest("hex"));
