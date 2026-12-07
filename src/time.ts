export interface ParsedWallClock {
	/** Recorded local calendar date YYYY-MM-DD (never converted to viewer's timezone). */
	calendarDate: string;
	year: number;
	month: number;
	day: number;
	hour: number;
	minute: number;
	second: number;
	/** Offset string as recorded, e.g. "+08:00", "-04:00", or "Z". */
	offsetStr: string;
	/** Offset in minutes east of UTC (e.g. +480 for +08:00, -240 for -04:00). */
	offsetMinutes: number;
	/** Exact UTC epoch milliseconds for true physical elapsed-time calculations. */
	epochMs: number;
}

const ISO_LOCAL_RE =
	/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:\d{2})?$/;

const WEEKDAY_ZH = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

export function pad2(n: number): string {
	return String(Math.trunc(n)).padStart(2, "0");
}

export function formatOffsetMinutes(offsetMinutesEast: number): string {
	const sign = offsetMinutesEast >= 0 ? "+" : "-";
	const abs = Math.abs(Math.trunc(offsetMinutesEast));
	const hh = Math.floor(abs / 60);
	const mm = abs % 60;
	return `${sign}${pad2(hh)}:${pad2(mm)}`;
}

export function parseOffsetMinutes(offsetStr: string): number {
	if (!offsetStr || offsetStr === "Z") return 0;
	const match = /^([+-])(\d{2}):(\d{2})$/.exec(offsetStr);
	if (!match) return 0;
	const sign = match[1] === "-" ? -1 : 1;
	return sign * (Number(match[2]) * 60 + Number(match[3]));
}

/**
 * Format a JS Date into ISO-8601 preserving the device's current local offset,
 * e.g. "2026-12-07T08:32:10+08:00".
 */
export function formatLocalIso(date: Date = new Date()): string {
	const y = date.getFullYear();
	const m = pad2(date.getMonth() + 1);
	const d = pad2(date.getDate());
	const hh = pad2(date.getHours());
	const mm = pad2(date.getMinutes());
	const ss = pad2(date.getSeconds());
	const offsetEast = -date.getTimezoneOffset();
	return `${y}-${m}-${d}T${hh}:${mm}:${ss}${formatOffsetMinutes(offsetEast)}`;
}

export function getDeviceOffsetString(date: Date = new Date()): string {
	return formatOffsetMinutes(-date.getTimezoneOffset());
}

export function getSystemTimeZone(): string {
	try {
		return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
	} catch {
		return "UTC";
	}
}

/**
 * Parse the recorded local wall-clock components directly from an ISO string
 * without converting through the viewer's local timezone.
 */
export function parseLocalWallClock(ts: string): ParsedWallClock | null {
	const match = ISO_LOCAL_RE.exec(ts.trim());
	if (!match) return null;

	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	const hour = Number(match[4]);
	const minute = Number(match[5]);
	const second = match[6] ? Number(match[6]) : 0;
	const offsetStr = match[7] ?? "+00:00";
	const offsetMinutes = parseOffsetMinutes(offsetStr);

	const utcWallMs = Date.UTC(year, month - 1, day, hour, minute, second);
	const epochMs = match[7] ? utcWallMs - offsetMinutes * 60_000 : Date.parse(ts);
	if (!Number.isFinite(epochMs)) return null;

	return {
		calendarDate: `${match[1]}-${match[2]}-${match[3]}`,
		year,
		month,
		day,
		hour,
		minute,
		second,
		offsetStr,
		offsetMinutes,
		epochMs,
	};
}

function parseCalendarDateUtcMs(dateStr: string): number {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
	if (!match) {
		throw new Error(`Invalid calendar date: ${dateStr}`);
	}
	return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

export function isValidCalendarDate(dateStr: string): boolean {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
	if (!match) return false;
	const y = Number(match[1]);
	const m = Number(match[2]);
	const d = Number(match[3]);
	const dt = new Date(Date.UTC(y, m - 1, d));
	return (
		dt.getUTCFullYear() === y &&
		dt.getUTCMonth() === m - 1 &&
		dt.getUTCDate() === d
	);
}

/** DST-safe Gregorian calendar date addition. */
export function addCalendarDays(dateStr: string, deltaDays: number): string {
	const ms = parseCalendarDateUtcMs(dateStr) + deltaDays * 86_400_000;
	const dt = new Date(ms);
	return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

/** Returns whole calendar days (a - b), immune to DST. */
export function diffCalendarDays(dateA: string, dateB: string): number {
	return Math.round((parseCalendarDateUtcMs(dateA) - parseCalendarDateUtcMs(dateB)) / 86_400_000);
}

/**
 * Determine the default logical date for an ISO timestamp given dayCutoffHour (e.g. 4 => 04:00).
 * Uses recorded local wall-clock hour, never viewer's timezone.
 */
export function computeLogicalDate(ts: string, dayCutoffHour: number): string {
	const parsed = parseLocalWallClock(ts);
	if (!parsed) {
		throw new Error(`Invalid ISO timestamp: ${ts}`);
	}
	const cutoff = Math.max(0, Math.min(12, Math.trunc(dayCutoffHour)));
	if (parsed.hour < cutoff) {
		return addCalendarDays(parsed.calendarDate, -1);
	}
	return parsed.calendarDate;
}

export function getCurrentLogicalDate(now: Date = new Date(), dayCutoffHour = 4): string {
	return computeLogicalDate(formatLocalIso(now), dayCutoffHour);
}

/**
 * Express a timestamp as continuous wall-clock hours relative to logicalDay 00:00.
 * Example: 2026-12-08T00:35:00+08:00 assigned to logicalDay 2026-12-07 => 24.5833...
 */
export function wallClockHoursRelativeToDay(ts: string, logicalDay: string): number | null {
	const parsed = parseLocalWallClock(ts);
	if (!parsed) return null;
	const dayDiff = diffCalendarDays(parsed.calendarDate, logicalDay);
	return dayDiff * 24 + parsed.hour + parsed.minute / 60 + parsed.second / 3600;
}

/** Format recorded wall-clock HH:mm directly from ISO string. */
export function formatWallClockHHMM(ts: string): string {
	const parsed = parseLocalWallClock(ts);
	if (!parsed) return ts;
	return `${pad2(parsed.hour)}:${pad2(parsed.minute)}`;
}

/** Format relative hours for chart axes ("compact") or tooltips/stats ("verbose"). */
export function formatRelativeHours(hours: number, style: "compact" | "verbose" = "compact"): string {
	if (!Number.isFinite(hours)) return "--:--";
	const totalMins = Math.round(hours * 60);
	const dayOffset = Math.floor(totalMins / 1440);
	const modMins = ((totalMins % 1440) + 1440) % 1440;
	const hh = Math.floor(modMins / 60);
	const mm = modMins % 60;
	const clock = `${pad2(hh)}:${pad2(mm)}`;

	if (dayOffset === 0) return clock;
	if (dayOffset > 0) {
		if (style === "verbose") {
			return dayOffset === 1 ? `次日 ${clock}` : `+${dayOffset}日 ${clock}`;
		}
		return dayOffset === 1 ? `+${clock}` : `+${dayOffset}d ${clock}`;
	}
	if (style === "verbose") {
		return dayOffset === -1 ? `前日 ${clock}` : `${dayOffset}日 ${clock}`;
	}
	return `-${clock}`;
}

/**
 * Compute true physical elapsed minutes between two ISO timestamps.
 * Immune to timezone shifts and DST transitions.
 */
export function computeDurationMinutes(startTs: string, endTs: string): number | null {
	const start = parseLocalWallClock(startTs);
	const end = parseLocalWallClock(endTs);
	if (!start || !end) return null;
	return (end.epochMs - start.epochMs) / 60_000;
}

export function formatDurationMinutes(minutes: number): string {
	if (!Number.isFinite(minutes)) return "--";
	const rounded = Math.round(minutes);
	if (rounded < 60) return `${rounded}m`;
	const h = Math.floor(rounded / 60);
	const m = rounded % 60;
	return m === 0 ? `${h}h` : `${h}h ${pad2(m)}m`;
}

/**
 * Shift an ISO timestamp by deltaMinutes while preserving its original recorded UTC offset.
 */
export function shiftTimestampMinutes(ts: string, deltaMinutes: number): string {
	const parsed = parseLocalWallClock(ts);
	if (!parsed) {
		throw new Error(`Invalid ISO timestamp: ${ts}`);
	}
	const shiftedLocalMs = parsed.epochMs + deltaMinutes * 60_000 + parsed.offsetMinutes * 60_000;
	const dt = new Date(shiftedLocalMs);
	const offsetStr = parsed.offsetStr === "Z" ? "+00:00" : parsed.offsetStr;
	return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}T${pad2(dt.getUTCHours())}:${pad2(dt.getUTCMinutes())}:${pad2(dt.getUTCSeconds())}${offsetStr}`;
}

/**
 * Build an ISO timestamp from local calendar date ("YYYY-MM-DD") and time ("HH:mm") with an explicit offset.
 */
export function buildTimestampFromLocalParts(
	calendarDate: string,
	timeHHMM: string,
	offsetStr: string = getDeviceOffsetString(),
	seconds = 0
): string {
	if (!isValidCalendarDate(calendarDate)) {
		throw new Error(`Invalid calendar date: ${calendarDate}`);
	}
	const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(timeHHMM.trim());
	if (!match) {
		throw new Error(`Invalid time string: ${timeHHMM}`);
	}
	const hh = Number(match[1]);
	const mm = Number(match[2]);
	const ss = match[3] ? Number(match[3]) : seconds;
	if (hh < 0 || hh > 23 || mm < 0 || mm > 59 || ss < 0 || ss > 59) {
		throw new Error(`Time out of range: ${timeHHMM}`);
	}
	const normalizedOffset = offsetStr === "Z" ? "+00:00" : offsetStr;
	return `${calendarDate}T${pad2(hh)}:${pad2(mm)}:${pad2(ss)}${normalizedOffset}`;
}

export function getMonthKey(day: string): string {
	return day.slice(0, 7);
}

export function listDaysInRange(startDay: string, endDay: string): string[] {
	const count = diffCalendarDays(endDay, startDay);
	if (count < 0) return [];
	const out: string[] = [];
	for (let i = 0; i <= count; i++) {
		out.push(addCalendarDays(startDay, i));
	}
	return out;
}

export function listMonthsInRange(startDay: string, endDay: string): string[] {
	if (diffCalendarDays(endDay, startDay) < 0) return [];
	const [sy, sm] = startDay.split("-").map(Number);
	const [ey, em] = endDay.split("-").map(Number);
	const out: string[] = [];
	let y = sy;
	let m = sm;
	while (y < ey || (y === ey && m <= em)) {
		out.push(`${y}-${pad2(m)}`);
		m += 1;
		if (m > 12) {
			m = 1;
			y += 1;
		}
	}
	return out;
}

export function formatDayWithWeekday(day: string): string {
	const ms = parseCalendarDateUtcMs(day);
	const dt = new Date(ms);
	const wd = WEEKDAY_ZH[dt.getUTCDay()];
	return `${day} ${wd}`;
}

export function formatShortDay(day: string): string {
	return day.slice(5);
}

export function formatShortDayWithWeekday(day: string): string {
	const ms = parseCalendarDateUtcMs(day);
	const dt = new Date(ms);
	const wd = WEEKDAY_ZH[dt.getUTCDay()];
	return `${day.slice(5)} ${wd}`;
}
