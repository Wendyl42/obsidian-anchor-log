import test from "node:test";
import assert from "node:assert/strict";
import {
	computeDailyTimeline,
	computeEventTrend,
	computePairDurationTrend,
} from "../src/analytics.ts";
import type { DurationPair, EventRecord } from "../src/types.ts";

function mkEvent(
	id: string,
	day: string,
	ts: string,
	event: string,
	note = ""
): EventRecord {
	return {
		id,
		kind: "event",
		ts,
		tz: "Asia/Shanghai",
		day,
		event,
		note,
		backfilled: false,
	};
}

test("computeEventTrend handles missing days, cross-midnight mean, and multi-event modes", () => {
	const events: EventRecord[] = [
		mkEvent("b1", "2026-12-01", "2026-12-01T23:30:00+08:00", "bedtime"),
		// 2026-12-02 missing (N/A)
		mkEvent("b3", "2026-12-03", "2026-12-04T00:30:00+08:00", "bedtime"),
		mkEvent("m1", "2026-12-01", "2026-12-01T12:00:00+08:00", "meal_end"),
		mkEvent("m2", "2026-12-01", "2026-12-01T19:30:00+08:00", "meal_end"),
	];

	const bedTrend = computeEventTrend(events, "2026-12-01", "2026-12-03", "bedtime", "last");
	assert.equal(bedTrend.stats.totalDays, 3);
	assert.equal(bedTrend.stats.recordedDays, 2);
	assert.equal(bedTrend.days[1].primaryHours, null); // missing day stays null
	// Mean of 23.5 and 24.5 must be 24.0 (midnight), NOT 12.0!
	assert.ok(bedTrend.stats.meanHours !== null);
	assert.ok(Math.abs(bedTrend.stats.meanHours - 24.0) < 1e-6);

	const mealFirst = computeEventTrend(events, "2026-12-01", "2026-12-01", "meal_end", "first");
	assert.equal(mealFirst.days[0].primaryHours, 12.0);
	const mealLast = computeEventTrend(events, "2026-12-01", "2026-12-01", "meal_end", "last");
	assert.equal(mealLast.days[0].primaryHours, 19.5);
	const mealAll = computeEventTrend(events, "2026-12-01", "2026-12-01", "meal_end", "all");
	assert.equal(mealAll.stats.totalEvents, 2);
	assert.equal(mealAll.stats.meanHours, 15.75);
});

test("computePairDurationTrend handles same-day shower and cross-day sleep across DST", () => {
	const showerPair: DurationPair = {
		id: "shower_duration",
		label: "洗澡耗时",
		startEventId: "shower_start",
		endEventId: "shower_end",
		crossDay: false,
		description: "",
	};
	const bedPair: DurationPair = {
		id: "time_in_bed",
		label: "估算在床时长",
		startEventId: "bedtime",
		endEventId: "wake_up",
		crossDay: true,
		description: "",
	};

	const events: EventRecord[] = [
		mkEvent("s1", "2026-12-07", "2026-12-07T21:10:00+08:00", "shower_start"),
		mkEvent("s2", "2026-12-07", "2026-12-07T21:52:00+08:00", "shower_end"),
		// Cross-day bedtime past midnight on logical day 2026-12-06 -> wake_up on 2026-12-07
		mkEvent("bed0", "2026-12-06", "2026-12-07T00:30:00+08:00", "bedtime"),
		mkEvent("wake1", "2026-12-07", "2026-12-07T08:30:00+08:00", "wake_up"),
		// US Spring Forward night (2027-03-13 23:30 EST -> 2027-03-14 08:00 EDT = 450 min)
		mkEvent("bed_dst", "2027-03-13", "2027-03-13T23:30:00-05:00", "bedtime"),
		mkEvent("wake_dst", "2027-03-14", "2027-03-14T08:00:00-04:00", "wake_up"),
	];

	const showerRes = computePairDurationTrend(events, "2026-12-07", "2026-12-08", showerPair);
	assert.equal(showerRes.days[0].durationMinutes, 42);
	assert.equal(showerRes.days[1].durationMinutes, null);
	assert.equal(showerRes.stats.validDays, 1);

	const sleepRes = computePairDurationTrend(events, "2026-12-07", "2026-12-07", bedPair);
	assert.equal(sleepRes.days[0].durationMinutes, 480);

	const dstSleepRes = computePairDurationTrend(events, "2027-03-14", "2027-03-14", bedPair);
	assert.equal(dstSleepRes.days[0].durationMinutes, 450);
});

test("computeDailyTimeline orders newest-first and scales hour bounds across midnight", () => {
	const events: EventRecord[] = [
		mkEvent("e1", "2026-12-06", "2026-12-06T08:15:00+08:00", "wake_up"),
		mkEvent("e2", "2026-12-07", "2026-12-08T01:15:00+08:00", "bedtime"),
	];
	const timeline = computeDailyTimeline(events, "2026-12-06", "2026-12-07");
	assert.equal(timeline.rows[0].day, "2026-12-07");
	assert.equal(timeline.rows[1].day, "2026-12-06");
	assert.ok(timeline.minHour <= 8);
	assert.ok(timeline.maxHour >= 26);
});
