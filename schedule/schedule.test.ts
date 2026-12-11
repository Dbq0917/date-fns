import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  buildMonthSegments,
  civilFromDays,
  daysFromCivil,
  daysInMonth,
  isLeapYear,
  isoWeekday,
  weekBucketCount,
  weekBucketIndex,
} from "./calendar.ts";
import {
  DEFAULT_MONTH_COUNT,
  SLOTS_PER_DAY,
  buildLayout,
  createBoard,
  exportBoard,
  importBoard,
  renderBoard,
  weekBucketAtCell,
} from "./board.ts";

const REPLAY_START_YEAR = 2024;

describe("UTC civil-date conversions", () => {
  it("round-trips every month boundary from 1900 through 2100", () => {
    for (let year = 1900; year <= 2100; year++) {
      for (let month = 1; month <= 12; month++) {
        const length = daysInMonth(year, month);
        for (const day of [1, length]) {
          const index = daysFromCivil(year, month, day);
          expect(civilFromDays(index)).toEqual({ year, month, day });
        }
      }
    }
  });

  it("matches the Unix epoch and known leap-year boundaries", () => {
    expect(daysFromCivil(1970, 1, 1)).toBe(0);
    expect(civilFromDays(0)).toEqual({ year: 1970, month: 1, day: 1 });
    expect(isLeapYear(2024)).toBe(true);
    expect(isLeapYear(1900)).toBe(false);
    expect(isLeapYear(2000)).toBe(true);
    expect(daysInMonth(2024, 2)).toBe(29);
    expect(daysInMonth(2025, 2)).toBe(28);
  });

  it("computes ISO weekdays without touching the host time zone", () => {
    expect(isoWeekday(daysFromCivil(2024, 1, 1))).toBe(1); // Monday
    expect(isoWeekday(daysFromCivil(2024, 1, 7))).toBe(7); // Sunday
  });
});

describe("month segments", () => {
  it("builds 25 calendar-true segments ending on every real month end", () => {
    const layout = buildLayout({ startYear: REPLAY_START_YEAR });
    expect(layout.monthSegments).toHaveLength(DEFAULT_MONTH_COUNT);

    for (const segment of layout.monthSegments) {
      expect(segment.days).toBeGreaterThanOrEqual(28);
      expect(segment.days).toBeLessThanOrEqual(31);
      const end = civilFromDays(segment.endDay);
      expect(end.day).toBe(daysInMonth(segment.year, segment.month));
      expect(end.year).toBe(segment.year);
      expect(end.month).toBe(segment.month);
    }
  });

  it("uses variable 28/29/30/31-day lengths instead of fixed strides", () => {
    const { monthSegments } = buildLayout({ startYear: REPLAY_START_YEAR });
    const lengths = new Set(monthSegments.map((segment) => segment.days));
    expect([...lengths].sort((a, b) => a - b)).toEqual([28, 29, 30, 31]);
  });

  it("tiles the day range with no gaps and no overlaps", () => {
    const startDay = daysFromCivil(REPLAY_START_YEAR, 1, 1);
    const segments = buildMonthSegments(startDay, startDay + 762);
    let expectedStart = startDay;
    let expectedCell = 0;
    for (const segment of segments) {
      expect(segment.startDay).toBe(expectedStart);
      expect(segment.startCell).toBe(expectedCell);
      expectedStart = segment.endDay + 1;
      expectedCell = segment.endCell + 1;
    }
    expect(segments.reduce((total, segment) => total + segment.days, 0)).toBe(
      762,
    );
  });
});

describe("week buckets", () => {
  it("gives Monday-start and Sunday-start partitions the same bucket count", () => {
    const layout = buildLayout({ startYear: REPLAY_START_YEAR });
    expect(layout.mondayBucketCount).toBe(layout.sundayBucketCount);

    const startDay = daysFromCivil(REPLAY_START_YEAR, 1, 1);
    expect(weekBucketCount(startDay, startDay + 762, 1)).toBe(
      layout.mondayBucketCount,
    );
    expect(weekBucketCount(startDay, startDay + 762, 7)).toBe(
      layout.sundayBucketCount,
    );
  });

  it("anchors buckets to the epoch so they are window-independent", () => {
    const day = daysFromCivil(2024, 1, 1);
    expect(weekBucketIndex(day, 1)).toBe(2817);
    expect(weekBucketIndex(day, 7)).toBe(2817);
    expect(weekBucketIndex(daysFromCivil(2024, 1, 7), 7)).toBe(2818);
    expect(weekBucketIndex(daysFromCivil(2024, 1, 8), 1)).toBe(2818);
  });

  it("keeps all 96 cells of a day in one bucket under each convention", () => {
    const board = createBoard({ startYear: REPLAY_START_YEAR });
    for (let dayOffset = 0; dayOffset < board.layout.dayCount; dayOffset++) {
      const base = dayOffset * SLOTS_PER_DAY;
      for (let slot = 1; slot < SLOTS_PER_DAY; slot++) {
        expect(board.mondayBucketOfCell[base + slot]).toBe(
          board.mondayBucketOfCell[base],
        );
        expect(board.sundayBucketOfCell[base + slot]).toBe(
          board.sundayBucketOfCell[base],
        );
      }
    }
  });

  it("agrees on six weekdays per row between the two conventions", () => {
    const board = createBoard({ startYear: REPLAY_START_YEAR });
    let differ = 0;
    for (
      let cellIndex = 0;
      cellIndex < board.cellCount;
      cellIndex += SLOTS_PER_DAY
    ) {
      if (
        board.mondayBucketOfCell[cellIndex] !==
        board.sundayBucketOfCell[cellIndex]
      ) {
        differ++;
      }
    }
    // Only days whose UTC weekday is Sunday fall in different buckets.
    expect(differ).toBe(
      countSundays(board.layout.startDay, board.layout.dayCount),
    );
  });
});

function countSundays(startDay: number, dayCount: number): number {
  let sundays = 0;
  for (let offset = 0; offset < dayCount; offset++) {
    if (isoWeekday(startDay + offset) === 7) sundays++;
  }
  return sundays;
}

describe("rendered board", () => {
  it("also assigns every cell once over the legacy 760-day window", () => {
    const board = createBoard({
      startYear: REPLAY_START_YEAR,
      dayCount: 760,
    });
    expect(board.cellCount).toBe(72960);
    expect(board.layout.monthSegments).toHaveLength(DEFAULT_MONTH_COUNT);

    const counts = new Array(board.layout.monthSegments.length).fill(0);
    for (let cellIndex = 0; cellIndex < board.cellCount; cellIndex++) {
      const segment =
        board.layout.monthSegments[board.monthSegmentOfCell[cellIndex]];
      const day = board.dayOfCell(cellIndex);
      expect(day).toBeGreaterThanOrEqual(segment.startDay);
      expect(day).toBeLessThanOrEqual(segment.endDay);
      counts[board.monthSegmentOfCell[cellIndex]]++;
    }
    board.layout.monthSegments.forEach((segment, index) => {
      expect(counts[index]).toBe(segment.days * SLOTS_PER_DAY);
    });
    expect(counts.reduce((a, b) => a + b, 0)).toBe(72960);
    expect(board.layout.mondayBucketCount).toBe(board.layout.sundayBucketCount);
  });

  it("assigns every cell to exactly one month segment", () => {
    const board = createBoard({ startYear: REPLAY_START_YEAR });
    const counts = new Array(board.layout.monthSegments.length).fill(0);
    for (let cellIndex = 0; cellIndex < board.cellCount; cellIndex++) {
      const segmentIndex = board.monthSegmentOfCell[cellIndex];
      const segment = board.layout.monthSegments[segmentIndex];
      const day = board.dayOfCell(cellIndex);
      expect(day).toBeGreaterThanOrEqual(segment.startDay);
      expect(day).toBeLessThanOrEqual(segment.endDay);
      counts[segmentIndex]++;
    }
    board.layout.monthSegments.forEach((segment, index) => {
      expect(counts[index]).toBe(segment.days * SLOTS_PER_DAY);
    });
    expect(counts.reduce((a, b) => a + b, 0)).toBe(board.cellCount);
  });

  it("never moves early-morning cells across day boundaries", () => {
    const board = renderBoard(buildLayout({ startYear: REPLAY_START_YEAR }));
    for (let dayOffset = 0; dayOffset < board.layout.dayCount; dayOffset++) {
      for (let slot = 0; slot < SLOTS_PER_DAY; slot++) {
        const cellIndex = dayOffset * SLOTS_PER_DAY + slot;
        expect(board.dayOfCell(cellIndex)).toBe(
          board.layout.startDay + dayOffset,
        );
        expect(board.slotOfCell(cellIndex)).toBe(slot);
      }
    }
  });

  it("is deterministic across repeated runs", () => {
    const first = createBoard({ startYear: REPLAY_START_YEAR });
    const second = createBoard({ startYear: REPLAY_START_YEAR });
    expect(
      Buffer.from(first.monthSegmentOfCell).equals(
        Buffer.from(second.monthSegmentOfCell),
      ),
    ).toBe(true);
    expect(
      Buffer.from(first.mondayBucketOfCell).equals(
        Buffer.from(second.mondayBucketOfCell),
      ),
    ).toBe(true);
    expect(
      Buffer.from(first.sundayBucketOfCell).equals(
        Buffer.from(second.sundayBucketOfCell),
      ),
    ).toBe(true);
  });

  it("exposes week buckets through the helper API", () => {
    const board = createBoard({ startYear: REPLAY_START_YEAR });
    expect(weekBucketAtCell(board, 0, 1)).toBe(board.mondayBucketOfCell[0]);
    expect(weekBucketAtCell(board, 0, 7)).toBe(board.sundayBucketOfCell[0]);
  });
});

describe("binary export", () => {
  it("round-trips layout and every cell assignment", () => {
    const board = createBoard({ startYear: REPLAY_START_YEAR });
    const restored = importBoard(exportBoard(board));
    expect(restored.layout).toEqual(board.layout);
    expect(
      Buffer.from(restored.monthSegmentOfCell).equals(
        Buffer.from(board.monthSegmentOfCell),
      ),
    ).toBe(true);
    expect(
      Buffer.from(restored.mondayBucketOfCell).equals(
        Buffer.from(board.mondayBucketOfCell),
      ),
    ).toBe(true);
    expect(
      Buffer.from(restored.sundayBucketOfCell).equals(
        Buffer.from(board.sundayBucketOfCell),
      ),
    ).toBe(true);
  });

  it("produces byte-identical output on repeated exports", () => {
    const first = exportBoard(createBoard({ startYear: REPLAY_START_YEAR }));
    const second = exportBoard(createBoard({ startYear: REPLAY_START_YEAR }));
    expect(Buffer.from(first).equals(Buffer.from(second))).toBe(true);
  });

  it("stays under the 2800 KB export budget", () => {
    const bytes = exportBoard(createBoard({ startYear: REPLAY_START_YEAR }));
    expect(bytes.length).toBeLessThan(2800 * 1024);
  });

  it("rejects files with a bad magic header", () => {
    expect(() => importBoard(new Uint8Array([1, 2, 3, 4]))).toThrow(
      /Unrecognized/,
    );
  });
});

describe("time-zone independence", () => {
  it("renders byte-identical boards and exports in every container TZ", () => {
    const self = fileURLToPath(new URL("./tz.fingerprint.ts", import.meta.url));
    const digests = new Set<string>();
    for (const timeZone of [
      "UTC",
      "Asia/Shanghai",
      "America/New_York",
      "America/Los_Angeles",
    ]) {
      const result = spawnSync(
        process.execPath,
        ["--experimental-strip-types", self],
        {
          env: { ...process.env, TZ: timeZone, SCHEDULE_TZ_CHILD: "1" },
          encoding: "utf8",
        },
      );
      expect(result.status, result.stderr).toBe(0);
      digests.add(result.stdout.trim());
    }
    expect(digests.size).toBe(1);
  });
});
