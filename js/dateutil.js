const VIETNAM_TZ = "Asia/Ho_Chi_Minh";
const ROLLOVER_HOURS = 4;
const MS_PER_HOUR = 60 * 60 * 1000;

const vnDateFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: VIETNAM_TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/**
 * Return the journal date ("YYYY-MM-DD") in Asia/Ho_Chi_Minh timezone.
 * The journal day rolls over at 04:00 VN time (subtract 4 hours before reading the date).
 * @param {Date} [now=new Date()]
 * @returns {string}
 */
export function getJournalDate(now = new Date()) {
  const dateObj = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(dateObj.getTime())) {
    throw new Error("Invalid Date passed to getJournalDate");
  }

  const shifted = new Date(dateObj.getTime() - ROLLOVER_HOURS * MS_PER_HOUR);
  const parts = vnDateFormatter.formatToParts(shifted);

  const year = parts.find((p) => p.type === "year")?.value;
  const month = parts.find((p) => p.type === "month")?.value;
  const day = parts.find((p) => p.type === "day")?.value;

  return `${year}-${month}-${day}`;
}

/**
 * Add (or subtract) n calendar days from a "YYYY-MM-DD" string.
 * Pure UTC calendar arithmetic: immune to device timezone and DST.
 * @param {string} dateStr - "YYYY-MM-DD"
 * @param {number} n - integer days to add (can be negative)
 * @returns {string}
 */
export function addDays(dateStr, n) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) {
    throw new Error(`Invalid date string for addDays: "${dateStr}"`);
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  const utcDate = new Date(Date.UTC(year, month - 1, day + n));
  const nextYear = utcDate.getUTCFullYear();
  const nextMonth = String(utcDate.getUTCMonth() + 1).padStart(2, "0");
  const nextDay = String(utcDate.getUTCDate()).padStart(2, "0");

  return `${nextYear}-${nextMonth}-${nextDay}`;
}

/**
 * Format a "YYYY-MM-DD" string for display in Vietnamese or English.
 * @param {string} dateStr - "YYYY-MM-DD"
 * @param {"vi"|"en"} [lang="vi"]
 * @returns {string}
 */
export function formatDateForDisplay(dateStr, lang = "vi") {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) {
    return dateStr;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  // Use UTC noon + timeZone "UTC" so the calendar date never shifts on any device timezone.
  const utcDate = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));

  if (lang === "en") {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      weekday: "short",
      month: "short",
      day: "numeric",
      year: "numeric",
    }).format(utcDate);
  }

  return new Intl.DateTimeFormat("vi-VN", {
    timeZone: "UTC",
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(utcDate);
}

/**
 * Self-test journal date rollover logic using unambiguous UTC timestamps.
 * VN time is UTC+7:
 * - 2026-12-19 03:59 VN = 2026-12-18 20:59 UTC -> expects "2026-12-18"
 * - 2026-12-19 04:00 VN = 2026-12-18 21:00 UTC -> expects "2026-12-19"
 * - 2026-12-19 23:30 VN = 2026-12-19 16:30 UTC -> expects "2026-12-19"
 * @returns {boolean}
 */
export function selfTestDates() {
  const cases = [
    {
      label: "2026-12-19 03:59 VN",
      date: new Date(Date.UTC(2026, 11, 18, 20, 59, 0)),
      expected: "2026-12-18",
    },
    {
      label: "2026-12-19 04:00 VN",
      date: new Date(Date.UTC(2026, 11, 18, 21, 0, 0)),
      expected: "2026-12-19",
    },
    {
      label: "2026-12-19 23:30 VN",
      date: new Date(Date.UTC(2026, 11, 19, 16, 30, 0)),
      expected: "2026-12-19",
    },
  ];

  let allPassed = true;

  for (const test of cases) {
    const actual = getJournalDate(test.date);
    const passed = actual === test.expected;
    if (!passed) {
      allPassed = false;
    }
    console.log(
      `[dateutil] ${passed ? "PASS" : "FAIL"} | ${test.label} -> got "${actual}", expected "${test.expected}"`
    );
  }

  return allPassed;
}