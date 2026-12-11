/**
 * Realistic end-to-end benchmark.
 *
 * The pure engine in `benchmark.ts` only fills compact typed arrays. A real
 * board also materializes a per-cell record for the view layer, so this
 * benchmark measures that full workload: layout, cell assignment, view records
 * and binary export, including retained heap for the whole working set.
 *
 * Run with: node --expose-gc --experimental-strip-types schedule/benchmark.realistic.ts
 */

import {
  SLOTS_PER_DAY,
  createBoard,
  exportBoard,
  type ScheduleBoard,
} from "./board.ts";

interface CellRecord {
  cellIndex: number;
  dayOffset: number;
  slot: number;
  monthSegment: number;
  mondayBucket: number;
  sundayBucket: number;
}

const RENDER_TARGET_MS = 230;
const RENDER_LIMIT_MS = 260;
const COMBINED_LIMIT_MS = 540;
const MEMORY_LIMIT_BYTES = 90 * 1024 * 1024;
const EXPORT_LIMIT_BYTES = 2800 * 1024;
const WARMUP_RUNS = 3;
const MEASURED_RUNS = 15;

function median(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function materializeView(board: ScheduleBoard): CellRecord[] {
  const records = new Array<CellRecord>(board.cellCount);
  for (let cellIndex = 0; cellIndex < board.cellCount; cellIndex++) {
    records[cellIndex] = {
      cellIndex,
      dayOffset: (cellIndex / SLOTS_PER_DAY) | 0,
      slot: cellIndex % SLOTS_PER_DAY,
      monthSegment: board.monthSegmentOfCell[cellIndex],
      mondayBucket: board.mondayBucketOfCell[cellIndex],
      sundayBucket: board.sundayBucketOfCell[cellIndex],
    };
  }
  return records;
}

function main(): void {
  const gc = globalThis.gc;
  const collect = () => {
    if (gc) {
      gc();
      gc();
    }
  };

  for (let run = 0; run < WARMUP_RUNS; run++) {
    exportBoard(createBoard());
    materializeView(createBoard());
  }

  const renderSamples: number[] = [];
  const combinedSamples: number[] = [];
  let exportBytes = 0;

  for (let run = 0; run < MEASURED_RUNS; run++) {
    collect();
    const start = performance.now();
    const board = createBoard();
    const records = materializeView(board);
    const afterRender = performance.now();
    const exported = exportBoard(board);
    const afterExport = performance.now();

    if (records.length !== board.cellCount)
      throw new Error("view size mismatch");
    renderSamples.push(afterRender - start);
    combinedSamples.push(afterExport - start);
    exportBytes = exported.length;
  }

  collect();
  const heapBefore = process.memoryUsage().heapUsed;
  const retainedBoard = createBoard();
  const retainedRecords = materializeView(retainedBoard);
  exportBoard(retainedBoard);
  const heapAfter = process.memoryUsage().heapUsed;
  const retainedDelta = heapAfter - heapBefore;

  const renderMedian = median(renderSamples);
  const combinedMedian = median(combinedSamples);

  console.log("Realistic board workload (with per-cell view records)");
  console.log(`cells                        ${retainedBoard.cellCount}`);
  console.log(
    `render median (ms)           ${renderMedian.toFixed(2)}  (target ${RENDER_TARGET_MS}, limit ${RENDER_LIMIT_MS})`,
  );
  console.log(
    `render + export median (ms)  ${combinedMedian.toFixed(2)}  (limit ${COMBINED_LIMIT_MS})`,
  );
  console.log(
    `retained heap delta (MiB)    ${(retainedDelta / 1024 / 1024).toFixed(2)}  (limit 90)`,
  );
  console.log(
    `export size (KiB)            ${(exportBytes / 1024).toFixed(1)}  (limit 2800)`,
  );
  console.log(`view records                 ${retainedRecords.length}`);

  const failures: string[] = [];
  if (renderMedian > RENDER_LIMIT_MS) failures.push("render exceeds 260 ms");
  if (combinedMedian > COMBINED_LIMIT_MS)
    failures.push("render + export exceeds 540 ms");
  if (retainedDelta > MEMORY_LIMIT_BYTES) failures.push("heap exceeds 90 MiB");
  if (exportBytes > EXPORT_LIMIT_BYTES)
    failures.push("export exceeds 2800 KiB");

  if (failures.length > 0) {
    console.error(`\nBUDGET FAILURES: ${failures.join("; ")}`);
    process.exitCode = 1;
  } else {
    console.log("\nAll performance budgets met.");
  }
}

main();
