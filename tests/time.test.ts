import test from "node:test";
import assert from "node:assert/strict";
import {
	addCalendarDays,
	buildTimestampFromLocalParts,
	computeDurationMinutes,
	computeLogicalDate,
	diffCalendarDays,
	formatDurationMinutes,
	formatRelativeHours,
	listDaysInRange,
	listMonthsInRange,
	parseLocalWallClock,
	shiftTimestampMinutes,
	wallClockHoursRelativeToDay,
} from "../src/time.ts";

test("parseLocalWallClock preserves recorded wall-clock across timezones", () => {
	const shanghai = parseLocalWallClock("2026-12-07T08:30:15+08:00");
	assert.ok(shanghai);
	assert.equal(shanghai.calendarDate, "2026-12-07");
	assert.equal(shanghai.hour, 8);
	assert.equal(shanghai.minute, 30);
	assert.equal(shanghai.second, 15);
	assert.equal(shanghai.offsetStr, "+08:00");
	assert.equal(shanghai.offsetMinutes, 480);

	const newYorkEdt = parseLocalWallClock("2027-09-01T08:30:00-04:00");
	assert.ok(newYorkEdt);
	assert.equal(newYorkEdt.calendarDate, "2027-09-01");
	assert.equal(newYorkEdt.hour, 8);
	assert.equal(newYorkEdt.minute, 30);
	assert.equal(newYorkEdt.offsetMinutes, -240);
});

test("computeLogicalDate handles cross-midnight cutoff and year/month rollovers", () => {
	assert.equal(computeLogicalDate("2026-12-08T00:35:00+08:00", 4), "2026-12-07");
	assert.equal(computeLogicalDate("2026-12-08T03:59:59+08:00", 4), "2026-12-07");
	assert.equal(computeLogicalDate("2026-12-08T04:00:00+08:00", 4), "2026-12-08");
	assert.equal(computeLogicalDate("2027-01-01T00:45:00-05:00", 4), "2026-12-31");
});

test("wallClockHoursRelativeToDay maps post-midnight events continuously past 24:00", () => {
	const rel = wallClockHoursRelativeToDay("2026-12-08T00:45:00+08:00", "2026-12-07");
	assert.ok(rel !== null);
	assert.ok(Math.abs(rel - 24.75) < 1e-6);

	assert.equal(formatRelativeHours(24.75, "compact"), "+00:45");
	assert.equal(formatRelativeHours(24.75, "verbose"), "次日 00:45");
	assert.equal(formatRelativeHours(8.5, "compact"), "08:30");

	// Even when recorded in US EDT, wall-clock stays 08:30 regardless of viewer TZ
	const usRel = wallClockHoursRelativeToDay("2027-09-01T08:30:00-04:00", "2027-09-01");
	assert.equal(usRel, 8.5);
});

test("computeDurationMinutes gives exact physical elapsed time across US DST & timezone flights", () => {
	// Normal night: 23:30 -> 08:00 = 8h 30m = 510 min
	assert.equal(
		computeDurationMinutes("2026-12-07T23:30:00+08:00", "2026-12-08T08:00:00+08:00"),
		510
	);

	// US Spring Forward (2027-03-14 02:00 EST -> 03:00 EDT): 23:30 EST -> 08:00 EDT is only 7h 30m = 450 min!
	assert.equal(
		computeDurationMinutes("2027-03-13T23:30:00-05:00", "2027-03-14T08:00:00-04:00"),
		450
	);

	// US Fall Back (2027-11-07 02:00 EDT -> 01:00 EST): 23:30 EDT -> 08:00 EST is 9h 30m = 570 min!
	assert.equal(
		computeDurationMinutes("2027-11-06T23:30:00-04:00", "2027-11-07T08:00:00-05:00"),
		570
	);

	assert.equal(formatDurationMinutes(42), "42m");
	assert.equal(formatDurationMinutes(450), "7h 30m");
	assert.equal(formatDurationMinutes(480), "8h");
});

test("shiftTimestampMinutes shifts time accurately and preserves recorded offset", () => {
	assert.equal(
		shiftTimestampMinutes("2026-12-08T00:10:00+08:00", -15),
		"2026-12-07T23:55:00+08:00"
	);
	assert.equal(
		shiftTimestampMinutes("2027-09-01T08:05:00-04:00", -10),
		"2027-09-01T07:55:00-04:00"
	);
});

test("buildTimestampFromLocalParts & calendar helpers work across month/year boundaries", () => {
	assert.equal(
		buildTimestampFromLocalParts("2026-12-07", "08:05", "+08:00"),
		"2026-12-07T08:05:00+08:00"
	);
	assert.equal(addCalendarDays("2026-12-31", 1), "2027-01-01");
	assert.equal(addCalendarDays("2026-03-01", -1), "2026-02-28");
	assert.equal(diffCalendarDays("2027-01-02", "2026-12-30"), 3);
	assert.deepEqual(listDaysInRange("2026-12-30", "2027-01-01"), [
		"2026-12-30",
		"2026-12-31",
		"2027-01-01",
	]);
	assert.deepEqual(listMonthsInRange("2026-11-28", "2027-01-05"), [
		"2026-11",
		"2026-12",
		"2027-01",
	]);
});
