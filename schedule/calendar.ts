/**
 * Pure-integer UTC calendar math.
 *
 * Every function in this module operates on a *day index* — whole days since
 * the Unix epoch (1970-01-01) measured in UTC — or on plain (year, month, day)
 * components. No `Date` objects are ever constructed on these hot paths, so
 * results are identical in every container time zone and on every run.
 *
 * The conversion is Howard Hinnant's civil-date algorithm, which is exact for
 * the whole proleptic Gregorian range and uses only integer arithmetic.
 */

/** Days since 1970-01-01 (UTC) for the given proleptic Gregorian date. */
export function daysFromCivil(
  year: number,
  month: number,
  day: number,
): number {
  const adjustedYear = year - (month <= 2 ? 1 : 0);
  const era = Math.floor(adjustedYear / 400);
  const yearOfEra = adjustedYear - era * 400;
  const dayOfYear =
    Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const dayOfEra =
    yearOfEra * 365 +
    Math.floor(yearOfEra / 4) -
    Math.floor(yearOfEra / 100) +
    dayOfYear;
  return dayOfEra + era * 146097 - 719468;
}

/** Inverse of {@link daysFromCivil}: day index -> UTC civil date parts. */
export function civilFromDays(days: number): {
  year: number;
  month: number;
  day: number;
} {
  const shifted = days + 719468;
  const era = Math.floor(shifted / 146097);
  const dayOfEra = shifted - era * 146097;
  const yearOfEra = Math.floor(
    (dayOfEra -
      Math.floor(dayOfEra / 1460) +
      Math.floor(dayOfEra / 36524) -
      Math.floor(dayOfEra / 146096)) /
      365,
  );
  const dayOfYear =
    dayOfEra -
    (365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100));
  const monthPrime = Math.floor((5 * dayOfYear + 2) / 153);
  const day = dayOfYear - Math.floor((153 * monthPrime + 2) / 5) + 1;
  const month = monthPrime + (monthPrime < 10 ? 3 : -9);
  const year = yearOfEra + era * 400 + (month <= 2 ? 1 : 0);
  return { year, month, day };
}

export function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

export function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

/** UTC weekday: 1 = Monday ... 7 = Sunday (ISO 8601). */
export function isoWeekday(days: number): number {
  return ((((days + 3) % 7) + 7) % 7) + 1;
}

/**
 * Absolute week bucket index on an epoch-anchored grid.
 *
 * Both conventions share one epoch-anchored grid: the first block begins on
 * Monday 1970-01-05 (day 4) and a Sunday-start block is the same seven-day
 * span entered one day earlier (the preceding Sunday). Rows therefore agree on
 * six of every seven days — only Sundays land in a different bucket — and both
 * partitions carry the same number of buckets over any window. The anchor is
 * the fixed epoch, never the replay window or host time zone, so results are
 * stable across runs and containers.
 *
 * @param days UTC day index
 * @param weekStartsOn 1 for Monday, 7 for Sunday
 */
export function weekBucketIndex(days: number, weekStartsOn: 1 | 7): number {
  return Math.floor((days - 4 + (weekStartsOn === 7 ? 1 : 0)) / 7);
}

/** First UTC day index (inclusive) of the given week bucket. */
export function weekBucketStart(
  bucketIndex: number,
  weekStartsOn: 1 | 7,
): number {
  return bucketIndex * 7 + 4 - (weekStartsOn === 7 ? 1 : 0);
}

/** Number of distinct week buckets covered by a half-open day range. */
export function weekBucketCount(
  startDay: number,
  endDayExclusive: number,
  weekStartsOn: 1 | 7,
): number {
  return (
    weekBucketIndex(endDayExclusive - 1, weekStartsOn) -
    weekBucketIndex(startDay, weekStartsOn) +
    1
  );
}

export interface MonthSegment {
  /** Zero-based segment index within the replay. */
  index: number;
  year: number;
  /** 1-based month. */
  month: number;
  /** First UTC day index of the segment (inclusive). */
  startDay: number;
  /** Last UTC day index of the segment (inclusive) — the real month end. */
  endDay: number;
  /** Segment length in days (28, 29, 30 or 31 for full months). */
  days: number;
  /** First cell index of the segment (inclusive). */
  startCell: number;
  /** Last cell index of the segment (inclusive). */
  endCell: number;
}

/**
 * Builds calendar-true month segments for a half-open UTC day range.
 *
 * Segments end on every real month end, so their lengths follow the calendar
 * (28–31 days) instead of a fixed 28-day stride. The segments tile the range
 * with no gaps and no overlaps.
 */
export function buildMonthSegments(
  startDay: number,
  endDayExclusive: number,
): MonthSegment[] {
  const segments: MonthSegment[] = [];
  const first = civilFromDays(startDay);

  let year = first.year;
  let month = first.month;
  let cursorDay = startDay;
  let cursorCell = 0;
  let index = 0;

  while (cursorDay < endDayExclusive) {
    const monthStart = daysFromCivil(year, month, 1);
    const monthEnd = daysFromCivil(year, month, daysInMonth(year, month));
    const segmentStart = Math.max(cursorDay, monthStart);
    const segmentEnd = Math.min(endDayExclusive - 1, monthEnd);
    const segmentDays = segmentEnd - segmentStart + 1;
    segments.push({
      index,
      year,
      month,
      startDay: segmentStart,
      endDay: segmentEnd,
      days: segmentDays,
      startCell: cursorCell,
      endCell: cursorCell + segmentDays - 1,
    });
    cursorDay = segmentEnd + 1;
    cursorCell += segmentDays;
    index++;
    month++;
    if (month > 12) {
      month = 1;
      year++;
    }
  }
  return segments;
}
