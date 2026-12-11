/**
 * Scheduling board replay engine.
 *
 * The replay is a fixed grid of 15-minute cells (`SLOTS_PER_DAY = 96`) laid
 * over a UTC day range. Every cell is assigned exactly once to:
 *
 * - one calendar-true month segment (boundaries on real month ends),
 * - one Monday-start week bucket and one Sunday-start week bucket, both on
 *   epoch-anchored grids so the two partitions carry the same bucket count.
 *
 * All assignments are pure integer math over UTC day indices. No local-time
 * `Date` access happens anywhere, so the output is byte-for-byte identical in
 * any container time zone and across repeated runs.
 */

import {
  buildMonthSegments,
  daysInMonth,
  daysFromCivil,
  isoWeekday,
  weekBucketCount,
  weekBucketIndex,
  type MonthSegment,
} from "./calendar.ts";

export const SLOTS_PER_DAY = 96;
export const SLOT_DURATION_MINUTES = 1440 / SLOTS_PER_DAY;

/** Canonical replay starts on 2024-01-01 UTC. */
export const DEFAULT_START_YEAR = 2024;
/** 25 calendar-true months: 2024-01 through 2026-01. */
export const DEFAULT_MONTH_COUNT = 25;

export type WeekStartsOn = 1 | 7;

export interface BoardConfig {
  /** UTC year of January 1st on which the replay starts. */
  startYear?: number;
  /** Number of UTC days in the replay; defaults to 25 full months. */
  dayCount?: number;
}

export interface BoardLayout {
  startDay: number;
  endDayExclusive: number;
  dayCount: number;
  cellCount: number;
  monthSegments: MonthSegment[];
  mondayBucketCount: number;
  sundayBucketCount: number;
}

/**
 * The rendered board. Cell-level data lives in flat typed arrays indexed by
 * cell index, which keeps the working set compact (~7 bytes/cell) and avoids
 * per-cell object allocations.
 */
export class ScheduleBoard {
  readonly layout: BoardLayout;
  readonly cellCount: number;

  /** Calendar-true month segment index for each cell. */
  readonly monthSegmentOfCell: Uint8Array;
  /** Epoch-anchored Monday-start week bucket index for each cell. */
  readonly mondayBucketOfCell: Int32Array;
  /** Epoch-anchored Sunday-start week bucket index for each cell. */
  readonly sundayBucketOfCell: Int32Array;

  constructor(layout: BoardLayout) {
    this.layout = layout;
    this.cellCount = layout.cellCount;
    this.monthSegmentOfCell = new Uint8Array(this.cellCount);
    this.mondayBucketOfCell = new Int32Array(this.cellCount);
    this.sundayBucketOfCell = new Int32Array(this.cellCount);
  }

  /** UTC day index containing the given cell. */
  dayOfCell(cellIndex: number): number {
    return this.layout.startDay + Math.floor(cellIndex / SLOTS_PER_DAY);
  }

  /** 0-based slot within the day (0 = 00:00 UTC, 95 = 23:45 UTC). */
  slotOfCell(cellIndex: number): number {
    return cellIndex % SLOTS_PER_DAY;
  }
}

export function buildLayout(config: BoardConfig = {}): BoardLayout {
  const startYear = config.startYear ?? DEFAULT_START_YEAR;
  const startDay = daysFromCivil(startYear, 1, 1);
  const lastYear = startYear + 2;
  const lastMonth = 1;
  const defaultEndExclusive =
    daysFromCivil(lastYear, lastMonth, daysInMonth(lastYear, lastMonth)) + 1;
  const dayCount = config.dayCount ?? defaultEndExclusive - startDay;
  const endDayExclusive = startDay + dayCount;

  const monthSegments = buildMonthSegments(startDay, endDayExclusive);
  const mondayBucketCount = weekBucketCount(startDay, endDayExclusive, 1);
  const sundayBucketCount = weekBucketCount(startDay, endDayExclusive, 7);

  return {
    startDay,
    endDayExclusive,
    dayCount,
    cellCount: dayCount * SLOTS_PER_DAY,
    monthSegments,
    mondayBucketCount,
    sundayBucketCount,
  };
}

/**
 * Renders the board: fills every cell's month segment and week bucket
 * assignments in a single linear pass with no per-cell allocations.
 */
export function renderBoard(layout: BoardLayout): ScheduleBoard {
  const board = new ScheduleBoard(layout);
  const { startDay, dayCount, monthSegments } = layout;

  let segmentIndex = 0;
  let segment = monthSegments[0];

  for (let dayOffset = 0; dayOffset < dayCount; dayOffset++) {
    const day = startDay + dayOffset;
    while (day > segment.endDay) {
      segmentIndex++;
      segment = monthSegments[segmentIndex];
    }

    const mondayBucket = weekBucketIndex(day, 1);
    const sundayBucket = weekBucketIndex(day, 7);
    const cellBase = dayOffset * SLOTS_PER_DAY;

    for (let slot = 0; slot < SLOTS_PER_DAY; slot++) {
      const cellIndex = cellBase + slot;
      board.monthSegmentOfCell[cellIndex] = segmentIndex;
      board.mondayBucketOfCell[cellIndex] = mondayBucket;
      board.sundayBucketOfCell[cellIndex] = sundayBucket;
    }
  }

  return board;
}

/** Convenience entry point: layout + render in one call. */
export function createBoard(config: BoardConfig = {}): ScheduleBoard {
  return renderBoard(buildLayout(config));
}

const EXPORT_MAGIC = "SBV1";
const HEADER_FIELDS = 12;
const HEADER_BYTES = HEADER_FIELDS * 4;

/**
 * Deterministic compact binary export.
 *
 * Layout (all integers little-endian):
 * - 4-byte magic `"SBV1"`
 * - header: startDay, endDayExclusive, dayCount, cellCount, segmentCount,
 *   mondayBucketCount, sundayBucketCount, slotsPerDay, segmentTableOffset,
 *   segmentTableBytes, cellTableOffset, cellTableBytes
 * - segment table: 8 Int32 fields per segment
 * - cell table: 1 byte segment + 4 bytes Monday bucket + 4 bytes Sunday
 *   bucket per cell (9 bytes/cell)
 */
export function exportBoard(board: ScheduleBoard): Uint8Array {
  const { layout, cellCount } = board;
  const segmentCount = layout.monthSegments.length;
  const segmentTableBytes = segmentCount * 8 * 4;
  const cellTableBytes = cellCount * 9;
  const segmentTableOffset = HEADER_BYTES;
  const cellTableOffset = segmentTableOffset + segmentTableBytes;
  const totalBytes = cellTableOffset + cellTableBytes;

  const buffer = new ArrayBuffer(totalBytes);
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);

  bytes.set(new TextEncoder().encode(EXPORT_MAGIC), 0);
  const header = [
    layout.startDay,
    layout.endDayExclusive,
    layout.dayCount,
    cellCount,
    segmentCount,
    layout.mondayBucketCount,
    layout.sundayBucketCount,
    SLOTS_PER_DAY,
    segmentTableOffset,
    segmentTableBytes,
    cellTableOffset,
    cellTableBytes,
  ];
  for (let i = 0; i < HEADER_FIELDS; i++)
    view.setInt32(4 + i * 4, header[i], true);

  let offset = segmentTableOffset;
  for (const segment of layout.monthSegments) {
    const fields = [
      segment.index,
      segment.year,
      segment.month,
      segment.startDay,
      segment.endDay,
      segment.days,
      segment.startCell,
      segment.endCell,
    ];
    for (const value of fields) {
      view.setInt32(offset, value, true);
      offset += 4;
    }
  }

  for (let cellIndex = 0; cellIndex < cellCount; cellIndex++) {
    view.setUint8(offset, board.monthSegmentOfCell[cellIndex]);
    view.setInt32(offset + 1, board.mondayBucketOfCell[cellIndex], true);
    view.setInt32(offset + 5, board.sundayBucketOfCell[cellIndex], true);
    offset += 9;
  }

  return bytes;
}

export interface ImportedBoard {
  layout: BoardLayout;
  monthSegmentOfCell: Uint8Array;
  mondayBucketOfCell: Int32Array;
  sundayBucketOfCell: Int32Array;
}

/** Parses the output of {@link exportBoard} back into cell arrays. */
export function importBoard(data: Uint8Array): ImportedBoard {
  const magic = new TextDecoder().decode(data.subarray(0, 4));
  if (magic !== EXPORT_MAGIC) throw new Error("Unrecognized board export");
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);

  const header: number[] = [];
  for (let i = 0; i < HEADER_FIELDS; i++)
    header.push(view.getInt32(4 + i * 4, true));
  const [
    startDay,
    endDayExclusive,
    dayCount,
    cellCount,
    segmentCount,
    mondayBucketCount,
    sundayBucketCount,
    ,
    segmentTableOffset,
    ,
    cellTableOffset,
  ] = header;

  const monthSegments: MonthSegment[] = [];
  for (let i = 0; i < segmentCount; i++) {
    const base = segmentTableOffset + i * 32;
    monthSegments.push({
      index: view.getInt32(base, true),
      year: view.getInt32(base + 4, true),
      month: view.getInt32(base + 8, true),
      startDay: view.getInt32(base + 12, true),
      endDay: view.getInt32(base + 16, true),
      days: view.getInt32(base + 20, true),
      startCell: view.getInt32(base + 24, true),
      endCell: view.getInt32(base + 28, true),
    });
  }

  const monthSegmentOfCell = new Uint8Array(cellCount);
  const mondayBucketOfCell = new Int32Array(cellCount);
  const sundayBucketOfCell = new Int32Array(cellCount);
  let offset = cellTableOffset;
  for (let cellIndex = 0; cellIndex < cellCount; cellIndex++) {
    monthSegmentOfCell[cellIndex] = view.getUint8(offset);
    mondayBucketOfCell[cellIndex] = view.getInt32(offset + 1, true);
    sundayBucketOfCell[cellIndex] = view.getInt32(offset + 5, true);
    offset += 9;
  }

  return {
    layout: {
      startDay,
      endDayExclusive,
      dayCount,
      cellCount,
      monthSegments,
      mondayBucketCount,
      sundayBucketCount,
    },
    monthSegmentOfCell,
    mondayBucketOfCell,
    sundayBucketOfCell,
  };
}

/**
 * Reassigns a cell's month segment using real month-end boundaries.
 *
 * Segments are variable length, so callers that previously spread a capacity
 * table over fixed 28-day strides should read the segment index from the board
 * instead of deriving it from cell position.
 */
export function segmentAtCell(board: ScheduleBoard, cellIndex: number): number {
  return board.monthSegmentOfCell[cellIndex];
}

/** Week bucket for a cell under the requested convention. */
export function weekBucketAtCell(
  board: ScheduleBoard,
  cellIndex: number,
  weekStartsOn: WeekStartsOn,
): number {
  const buckets =
    weekStartsOn === 1 ? board.mondayBucketOfCell : board.sundayBucketOfCell;
  return buckets[cellIndex];
}

export { isoWeekday };
