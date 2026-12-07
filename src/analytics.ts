import type { DurationPair, EventRecord, TrendAggregationMode } from "./types.ts";
import {
	addCalendarDays,
	computeDurationMinutes,
	listDaysInRange,
	parseLocalWallClock,
	wallClockHoursRelativeToDay,
} from "./time.ts";

export interface EventTrendPoint {
	day: string;
	record: EventRecord;
	relativeHours: number;
}

export interface EventTrendDay {
	day: string;
	records: EventRecord[];
	primaryRecord: EventRecord | null;
	primaryHours: number | null;
	allPoints: EventTrendPoint[];
}

export interface EventTrendResult {
	eventId: string;
	mode: TrendAggregationMode;
	startDay: string;
	endDay: string;
	days: EventTrendDay[];
	stats: {
		totalDays: number;
		recordedDays: number;
		totalEvents: number;
		meanHours: number | null;
		medianHours: number | null;
		minHours: number | null;
		maxHours: number | null;
	};
}

export interface DurationSegment {
	start: EventRecord;
	end: EventRecord;
	durationMinutes: number;
}

export interface DurationTrendDay {
	day: string;
	durationMinutes: number | null;
	segments: DurationSegment[];
}

export interface DurationTrendResult {
	pair: DurationPair;
	startDay: string;
	endDay: string;
	days: DurationTrendDay[];
	stats: {
		totalDays: number;
		validDays: number;
		meanMinutes: number | null;
		medianMinutes: number | null;
		minMinutes: number | null;
		maxMinutes: number | null;
	};
}

export interface TimelinePoint {
	record: EventRecord;
	relativeHours: number;
}

export interface DailyTimelineRow {
	day: string;
	points: TimelinePoint[];
}

export interface DailyTimelineResult {
	startDay: string;
	endDay: string;
	rows: DailyTimelineRow[];
	minHour: number;
	maxHour: number;
}

function computeBasicStats(values: number[]): {
	mean: number | null;
	median: number | null;
	min: number | null;
	max: number | null;
} {
	if (values.length === 0) {
		return { mean: null, median: null, min: null, max: null };
	}
	const sorted = [...values].sort((a, b) => a - b);
	const sum = sorted.reduce((acc, v) => acc + v, 0);
	const mid = Math.floor(sorted.length / 2);
	const median =
		sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
	return {
		mean: sum / sorted.length,
		median,
		min: sorted[0],
		max: sorted[sorted.length - 1],
	};
}

function sortByEpoch(records: EventRecord[]): EventRecord[] {
	return [...records].sort((a, b) => {
		const pa = parseLocalWallClock(a.ts);
		const pb = parseLocalWallClock(b.ts);
		const diff = (pa?.epochMs ?? 0) - (pb?.epochMs ?? 0);
		return diff !== 0 ? diff : a.id.localeCompare(b.id);
	});
}

export function computeEventTrend(
	events: EventRecord[],
	startDay: string,
	endDay: string,
	eventId: string,
	mode: TrendAggregationMode = "last"
): EventTrendResult {
	const dayList = listDaysInRange(startDay, endDay);
	const byDay = new Map<string, EventRecord[]>();

	for (const ev of events) {
		if (ev.event !== eventId) continue;
		if (ev.day < startDay || ev.day > endDay) continue;
		const bucket = byDay.get(ev.day);
		if (bucket) {
			bucket.push(ev);
		} else {
			byDay.set(ev.day, [ev]);
		}
	}

	const days: EventTrendDay[] = [];
	const statValues: number[] = [];
	let recordedDays = 0;
	let totalEvents = 0;

	for (const day of dayList) {
		const sorted = sortByEpoch(byDay.get(day) ?? []);
		const allPoints: EventTrendPoint[] = [];

		for (const rec of sorted) {
			const rel = wallClockHoursRelativeToDay(rec.ts, day);
			if (rel !== null) {
				allPoints.push({ day, record: rec, relativeHours: rel });
			}
		}

		if (allPoints.length > 0) {
			recordedDays += 1;
			totalEvents += allPoints.length;
		}

		let primaryPoint: EventTrendPoint | null = null;
		if (allPoints.length > 0) {
			primaryPoint = mode === "first" ? allPoints[0] : allPoints[allPoints.length - 1];
		}

		if (mode === "all") {
			for (const pt of allPoints) {
				statValues.push(pt.relativeHours);
			}
		} else if (primaryPoint) {
			statValues.push(primaryPoint.relativeHours);
		}

		days.push({
			day,
			records: sorted,
			primaryRecord: primaryPoint ? primaryPoint.record : null,
			primaryHours: primaryPoint ? primaryPoint.relativeHours : null,
			allPoints,
		});
	}

	const basic = computeBasicStats(statValues);
	return {
		eventId,
		mode,
		startDay,
		endDay,
		days,
		stats: {
			totalDays: dayList.length,
			recordedDays,
			totalEvents,
			meanHours: basic.mean,
			medianHours: basic.median,
			minHours: basic.min,
			maxHours: basic.max,
		},
	};
}

const MAX_SAME_DAY_DURATION_MIN = 18 * 60;
const MAX_CROSS_DAY_DURATION_MIN = 20 * 60;

export function computePairDurationTrend(
	events: EventRecord[],
	startDay: string,
	endDay: string,
	pair: DurationPair
): DurationTrendResult {
	const dayList = listDaysInRange(startDay, endDay);
	const earliestNeeded = pair.crossDay ? addCalendarDays(startDay, -1) : startDay;

	const byDay = new Map<string, EventRecord[]>();
	for (const ev of events) {
		if (ev.event !== pair.startEventId && ev.event !== pair.endEventId) continue;
		if (ev.day < earliestNeeded || ev.day > endDay) continue;
		const bucket = byDay.get(ev.day);
		if (bucket) {
			bucket.push(ev);
		} else {
			byDay.set(ev.day, [ev]);
		}
	}

	const days: DurationTrendDay[] = [];
	const validValues: number[] = [];

	for (const day of dayList) {
		const segments: DurationSegment[] = [];

		if (pair.crossDay) {
			const prevDay = addCalendarDays(day, -1);
			const prevStarts = sortByEpoch(
				(byDay.get(prevDay) ?? []).filter((e) => e.event === pair.startEventId)
			);
			const currEnds = sortByEpoch(
				(byDay.get(day) ?? []).filter((e) => e.event === pair.endEventId)
			);
			if (prevStarts.length > 0 && currEnds.length > 0) {
				const startRec = prevStarts[prevStarts.length - 1];
				const endRec = currEnds[0];
				const mins = computeDurationMinutes(startRec.ts, endRec.ts);
				if (mins !== null && mins > 0 && mins <= MAX_CROSS_DAY_DURATION_MIN) {
					segments.push({ start: startRec, end: endRec, durationMinutes: mins });
				}
			}
		} else {
			const dayEvents = sortByEpoch(byDay.get(day) ?? []);
			let pendingStart: EventRecord | null = null;
			for (const ev of dayEvents) {
				if (ev.event === pair.startEventId) {
					pendingStart = ev;
				} else if (ev.event === pair.endEventId && pendingStart) {
					const mins = computeDurationMinutes(pendingStart.ts, ev.ts);
					if (mins !== null && mins > 0 && mins <= MAX_SAME_DAY_DURATION_MIN) {
						segments.push({ start: pendingStart, end: ev, durationMinutes: mins });
						pendingStart = null;
					}
				}
			}
		}

		if (segments.length > 0) {
			const totalMins = segments.reduce((acc, seg) => acc + seg.durationMinutes, 0);
			validValues.push(totalMins);
			days.push({ day, durationMinutes: totalMins, segments });
		} else {
			days.push({ day, durationMinutes: null, segments: [] });
		}
	}

	const basic = computeBasicStats(validValues);
	return {
		pair,
		startDay,
		endDay,
		days,
		stats: {
			totalDays: dayList.length,
			validDays: validValues.length,
			meanMinutes: basic.mean,
			medianMinutes: basic.median,
			minMinutes: basic.min,
			maxMinutes: basic.max,
		},
	};
}

export function computeDailyTimeline(
	events: EventRecord[],
	startDay: string,
	endDay: string,
	visibleEventIds?: Set<string>
): DailyTimelineResult {
	const dayList = listDaysInRange(startDay, endDay).reverse();
	const byDay = new Map<string, TimelinePoint[]>();
	let rawMin = Number.POSITIVE_INFINITY;
	let rawMax = Number.NEGATIVE_INFINITY;

	for (const ev of events) {
		if (ev.day < startDay || ev.day > endDay) continue;
		if (visibleEventIds && !visibleEventIds.has(ev.event)) continue;
		const rel = wallClockHoursRelativeToDay(ev.ts, ev.day);
		if (rel === null) continue;

		if (rel < rawMin) rawMin = rel;
		if (rel > rawMax) rawMax = rel;

		const pt: TimelinePoint = { record: ev, relativeHours: rel };
		const bucket = byDay.get(ev.day);
		if (bucket) {
			bucket.push(pt);
		} else {
			byDay.set(ev.day, [pt]);
		}
	}

	const rows: DailyTimelineRow[] = dayList.map((day) => {
		const pts = (byDay.get(day) ?? []).sort((a, b) => a.relativeHours - b.relativeHours);
		return { day, points: pts };
	});

	let minHour = 6;
	let maxHour = 25;
	if (Number.isFinite(rawMin) && Number.isFinite(rawMax)) {
		minHour = Math.floor(rawMin - 0.5);
		maxHour = Math.ceil(rawMax + 0.5);
		if (maxHour - minHour < 6) {
			const center = (minHour + maxHour) / 2;
			minHour = Math.floor(center - 3);
			maxHour = Math.ceil(center + 3);
		}
	}

	return { startDay, endDay, rows, minHour, maxHour };
}
