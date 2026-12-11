/**
 * Performance and footprint benchmark for the scheduling board replay.
 *
 * Run directly with Node's type stripping:
 *   node --experimental-strip-types schedule/benchmark.ts
 *
 * Budgets from the scheduling-board requirements:
 * - single render: target 230 ms, hard limit 260 ms
 * - render + export: at most 540 ms
 * - retained heap: at most 90 MiB
 * - export file: at most 2800 KiB
 */

import { buildLayout, createBoard, exportBoard, renderBoard } from "./board.ts";

const RENDER_TARGET_MS = 230;
const RENDER_LIMIT_MS = 260;
const RENDER_PLUS_EXPORT_LIMIT_MS = 540;
const MEMORY_LIMIT_BYTES = 90 * 1024 * 1024;
const EXPORT_LIMIT_BYTES = 2800 * 1024;
const WARMUP_RUNS = 5;
const MEASURED_RUNS = 30;

function median(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function measureGc(): () => number {
  const gc = globalThis.gc;
  return () => {
    if (gc) {
      gc();
      gc();
    }
    return process.memoryUsage().heapUsed;
  };
}

function main(): void {
  const layout = buildLayout();
  const collect = measureGc();

  for (let run = 0; run < WARMUP_RUNS; run++) {
    exportBoard(renderBoard(layout));
  }

  const renderSamples: number[] = [];
  const combinedSamples: number[] = [];
  let lastExportBytes = 0;

  for (let run = 0; run < MEASURED_RUNS; run++) {
    collect();
    const renderStart = performance.now();
    const board = renderBoard(layout);
    const renderEnd = performance.now();

    const exported = exportBoard(board);
    const exportEnd = performance.now();

    renderSamples.push(renderEnd - renderStart);
    combinedSamples.push(exportEnd - renderStart);
    lastExportBytes = exported.length;
  }

  const renderMedian = median(renderSamples);
  const combinedMedian = median(combinedSamples);

  collect();
  const heapBefore = process.memoryUsage().heapUsed;
  const retainedBoard = createBoard();
  exportBoard(retainedBoard);
  const heapAfter = process.memoryUsage().heapUsed;
  const retainedDelta = heapAfter - heapBefore;

  const results = [
    ["cells", retainedBoard.cellCount, ""],
    ["month segments", retainedBoard.layout.monthSegments.length, ""],
    [
      "week buckets (Mon / Sun)",
      `${retainedBoard.layout.mondayBucketCount} / ${retainedBoard.layout.sundayBucketCount}`,
      "",
    ],
    [
      "render median (ms)",
      renderMedian.toFixed(2),
      `target ${RENDER_TARGET_MS}, limit ${RENDER_LIMIT_MS}`,
    ],
    [
      "render + export median (ms)",
      combinedMedian.toFixed(2),
      `limit ${RENDER_PLUS_EXPORT_LIMIT_MS}`,
    ],
    [
      "retained heap delta (MiB)",
      (retainedDelta / 1024 / 1024).toFixed(2),
      `limit 90`,
    ],
    ["export size (KiB)", (lastExportBytes / 1024).toFixed(1), `limit 2800`],
  ] as const;

  for (const [label, value, note] of results) {
    console.log(`${label.padEnd(30)} ${String(value).padStart(12)}  ${note}`);
  }

  const failures: string[] = [];
  if (renderMedian > RENDER_LIMIT_MS) failures.push("render exceeds 260 ms");
  if (combinedMedian > RENDER_PLUS_EXPORT_LIMIT_MS) {
    failures.push("render + export exceeds 540 ms");
  }
  if (retainedDelta > MEMORY_LIMIT_BYTES) failures.push("heap exceeds 90 MiB");
  if (lastExportBytes > EXPORT_LIMIT_BYTES)
    failures.push("export exceeds 2800 KiB");

  if (failures.length > 0) {
    console.error(`\nBUDGET FAILURES: ${failures.join("; ")}`);
    process.exitCode = 1;
  } else {
    console.log("\nAll performance budgets met.");
  }
}

main();
