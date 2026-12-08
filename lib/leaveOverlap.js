/**
 * Leave overlap helpers.
 * A booking is a first day plus stored leave days. Weekends and public holidays
 * in that employee's country are skipped and do not use a leave day.
 * Fractional days occupy a full day for clash detection (ceil).
 * This walk matches leaveDaySpan in leave-policies.js.
 */

const fs = require("fs");
const path = require("path");

const MAX_LEAVE_WALK_DAYS = 3660;
let publicHolidayConfig = null;

function loadPublicHolidays() {
  if (publicHolidayConfig) return publicHolidayConfig;
  const file = path.join(__dirname, "..", "policy", "public-holidays.json");
  publicHolidayConfig = JSON.parse(fs.readFileSync(file, "utf8"));
  return publicHolidayConfig;
}

function toDateOnly(value) {
  if (value instanceof Date) {
    if (isNaN(value.getTime())) return null;
    return new Date(value.getFullYear(), value.getMonth(), value.getDate());
  }
  const match = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const d = new Date(value);
  if (isNaN(d.getTime())) return null;
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function dateKey(d) {
  return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
}

function isoDate(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatDateDisplay(d) {
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const yyyy = d.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

function isWeekend(d) {
  const day = d.getDay();
  return day === 0 || day === 6;
}

function holidayDateSet(country) {
  const set = new Set();
  if (!country) return set;
  const list = loadPublicHolidays().countries?.[country]?.holidays;
  if (!Array.isArray(list)) return set;
  for (const holiday of list) {
    if (holiday && holiday.date) set.add(String(holiday.date).slice(0, 10));
  }
  return set;
}

function isSkippedLeaveDay(date, holidayDates) {
  return isWeekend(date) || holidayDates.has(isoDate(date));
}

function workingDaySpan(startValue, days, country) {
  const startRaw = toDateOnly(startValue);
  const qty = Number(days) || 0;
  if (!startRaw || qty <= 0) return null;
  const needed = Math.max(1, Math.ceil(qty - 1e-9));
  const holidays = holidayDateSet(country);
  let guard = 0;
  const cursor = new Date(startRaw);
  while (isSkippedLeaveDay(cursor, holidays)) {
    cursor.setDate(cursor.getDate() + 1);
    guard += 1;
    if (guard > MAX_LEAVE_WALK_DAYS) return null;
  }
  const start = new Date(cursor);
  const leaveDates = [isoDate(start)];
  let counted = 1;
  const end = new Date(start);
  while (counted < needed) {
    end.setDate(end.getDate() + 1);
    guard += 1;
    if (guard > MAX_LEAVE_WALK_DAYS) break;
    if (!isSkippedLeaveDay(end, holidays)) {
      counted += 1;
      leaveDates.push(isoDate(end));
    }
  }
  const returnDate = new Date(end);
  do {
    returnDate.setDate(returnDate.getDate() + 1);
    guard += 1;
    if (guard > MAX_LEAVE_WALK_DAYS) break;
  } while (isSkippedLeaveDay(returnDate, holidays));
  return { start, end, returnDate, days: qty, leaveDates };
}

function rangesOverlap(a, b) {
  if (!a || !b) return false;
  return dateKey(a.start) <= dateKey(b.end) && dateKey(b.start) <= dateKey(a.end);
}

function leaveTypeLabel(type) {
  if (!type) return "Leave";
  const t = String(type);
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/**
 * Find clashes for a proposed leave against approved transactions and pending requests.
 * country is the employee's country code so public holidays are skipped.
 */
function findLeaveClashes({
  employeeId,
  dateISO,
  days,
  country = null,
  employeeTransactions = [],
  leaveRequests = [],
  excludeRequestId = null,
}) {
  const proposed = workingDaySpan(dateISO, days, country);
  if (!proposed) return [];

  const clashes = [];

  for (const tx of employeeTransactions || []) {
    if (!tx || !tx.dateISO) continue;
    const span = workingDaySpan(tx.dateISO, tx.days, country);
    if (!rangesOverlap(proposed, span)) continue;
    clashes.push({
      source: "approved",
      type: tx.type,
      days: Number(tx.days) || 0,
      dateISO: tx.dateISO,
      start: span.start,
      end: span.end,
      returnDate: span.returnDate,
      status: "approved",
    });
  }

  for (const req of leaveRequests || []) {
    if (!req || req.employeeId !== employeeId) continue;
    if (req.status !== "pending") continue;
    if (excludeRequestId && req.id === excludeRequestId) continue;
    const span = workingDaySpan(req.dateISO, req.days, country);
    if (!rangesOverlap(proposed, span)) continue;
    clashes.push({
      source: "pending",
      type: req.type,
      days: Number(req.days) || 0,
      dateISO: req.dateISO,
      start: span.start,
      end: span.end,
      returnDate: span.returnDate,
      status: "pending approval",
    });
  }

  return clashes;
}

function formatClashMessage(clashes) {
  if (!clashes.length) return "";
  const lines = clashes.map((c) => {
    const start = formatDateDisplay(c.start);
    const end = formatDateDisplay(c.end);
    const range = start === end ? start : `${start} to ${end}`;
    return `- ${leaveTypeLabel(c.type)}: ${c.days} day(s) on ${range} (${c.status})`;
  });
  return [
    "This leave request overlaps with existing leave:",
    ...lines,
    "",
    "Please ask your manager/Exco to edit or cancel the overlapping leave, or try another date.",
  ].join("\n");
}

module.exports = {
  toDateOnly,
  workingDaySpan,
  rangesOverlap,
  findLeaveClashes,
  formatClashMessage,
  formatDateDisplay,
  leaveTypeLabel,
};
