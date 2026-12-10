import test from "node:test";
import assert from "node:assert/strict";
import { createDefaultConfig } from "../src/types.ts";
import type { DayNoteRecord, EventRecord } from "../src/types.ts";
import {
	parseConfigMarkdown,
	parseMonthlyMarkdown,
	serializeConfigMarkdown,
	serializeMonthlyMarkdown,
	slugifyEventId,
} from "../src/storage.ts";

test("config.md round-trips event definitions, descriptions, and pairs", () => {
	const cfg = createDefaultConfig();
	cfg.dayCutoffHour = 5;
	cfg.events[0].description = "双脚落地离开床铺，含备注 | 管道符测试";

	const md = serializeConfigMarkdown(cfg, "2026-12-07T12:00:00+08:00");
	assert.match(md, /type: anchor-log-config/);
	assert.match(md, /洗澡耗时/);
	assert.match(md, /双脚落地离开床铺/);
	assert.match(md, /## 月度日志格式（供 AI Agent 解析）/);
	assert.match(md, /YYYY-MM\.md/);
	assert.match(md, /backfilled: true/);

	const parsed = parseConfigMarkdown(md);
	assert.ok(parsed);
	assert.equal(parsed.dayCutoffHour, 5);
	assert.equal(parsed.events.length, cfg.events.length);
	assert.equal(parsed.events[0].description, "双脚落地离开床铺，含备注 | 管道符测试");
	assert.equal(parsed.pairs.length, 3);
});

test("monthly YYYY-MM.md round-trips and deduplicates Obsidian Sync merge duplicates", () => {
	const events: EventRecord[] = [
		{
			id: "evt_1",
			kind: "event",
			ts: "2026-12-07T08:30:00+08:00",
			tz: "Asia/Shanghai",
			day: "2026-12-07",
			event: "wake_up",
			note: "早醒",
			backfilled: false,
		},
		{
			id: "evt_2",
			kind: "event",
			ts: "2026-12-08T00:35:00+08:00",
			tz: "Asia/Shanghai",
			day: "2026-12-07",
			event: "bedtime",
			note: "",
			backfilled: false,
		},
	];
	const dayNotes = new Map<string, DayNoteRecord>([
		[
			"2026-12-07",
			{
				id: "day_2026-12-07",
				kind: "day_note",
				day: "2026-12-07",
				note: "居家喝酒，提前洗澡",
				updated: "2026-12-07T22:00:00+08:00",
			},
		],
	]);

	const md = serializeMonthlyMarkdown("2026-12", events, dayNotes);
	const parsed = parseMonthlyMarkdown(md);
	assert.equal(parsed.malformedLines, 0);
	assert.equal(parsed.events.length, 2);
	assert.equal(parsed.dayNotes.get("2026-12-07")?.note, "居家喝酒，提前洗澡");

	// Simulate an Obsidian Sync diff-match-patch duplicate + edited line + malformed stray line
	const mergedWithDuplicates = md.replace(
		"```jsonl\n",
		`\`\`\`jsonl\n${JSON.stringify({
			...events[0],
			note: "旧备注",
			updated: "2026-12-07T08:31:00+08:00",
		})}\n${JSON.stringify({
			...events[0],
			note: "更新后的备注",
			updated: "2026-12-07T08:40:00+08:00",
		})}\nnot valid json line\n`
	);

	const recovered = parseMonthlyMarkdown(mergedWithDuplicates);
	assert.equal(recovered.malformedLines, 1);
	assert.equal(recovered.events.length, 2);
	const wake = recovered.events.find((e) => e.id === "evt_1");
	assert.equal(wake?.note, "更新后的备注");
});

test("slugifyEventId generates unique stable slugs for ASCII and Chinese labels", () => {
	const existing = new Set<string>(["wake_up", "event"]);
	assert.equal(slugifyEventId("Coffee Intake", existing), "coffee_intake");
	assert.equal(slugifyEventId("吃镁补剂", existing), "event_2");
	existing.add("event_2");
	assert.equal(slugifyEventId("喝咖啡", existing), "event_3");
});
