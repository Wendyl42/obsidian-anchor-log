import test from "node:test";
import assert from "node:assert/strict";
import {
	computeDailyTimeline,
	computeEventTrend,
	computePairDurationTrend,
} from "../src/analytics.ts";
import {
	renderDailyTimelineChart,
	renderDurationTrendChart,
	renderEventTrendChart,
} from "../src/charts.ts";
import { createDefaultConfig } from "../src/types.ts";
import type { EventRecord } from "../src/types.ts";

class FakeElement {
	tagName: string;
	className = "";
	textContent = "";
	attrs = new Map<string, string>();
	children: FakeElement[] = [];
	listeners = new Map<string, Array<() => void>>();

	constructor(tagName: string) {
		this.tagName = tagName;
	}

	setAttribute(k: string, v: string): void {
		this.attrs.set(k, v);
	}

	appendChild(child: FakeElement): FakeElement {
		this.children.push(child);
		return child;
	}

	addEventListener(event: string, cb: () => void): void {
		const list = this.listeners.get(event) ?? [];
		list.push(cb);
		this.listeners.set(event, list);
	}

	findAll(tag: string): FakeElement[] {
		const out: FakeElement[] = [];
		const walk = (node: FakeElement): void => {
			if (node.tagName === tag) out.push(node);
			for (const c of node.children) walk(c);
		};
		walk(this);
		return out;
	}
}

function installFakeDocument(): () => void {
	const g = globalThis as unknown as Record<string, unknown>;
	const prev = g.document;
	g.document = {
		createElement: (tag: string) => new FakeElement(tag),
		createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
	};
	return () => {
		if (prev === undefined) {
			delete g.document;
		} else {
			g.document = prev;
		}
	};
}

test("SVG charts render polylines, bars, swimlanes, and click handlers cleanly", () => {
	const restore = installFakeDocument();
	try {
		const cfg = createDefaultConfig();
		const eventsById = new Map(cfg.events.map((e) => [e.id, e]));
		const records: EventRecord[] = [
			{
				id: "e1",
				kind: "event",
				ts: "2026-12-01T23:40:00+08:00",
				tz: "Asia/Shanghai",
				day: "2026-12-01",
				event: "bedtime",
				note: "",
				backfilled: false,
			},
			{
				id: "e2",
				kind: "event",
				ts: "2026-12-03T00:20:00+08:00",
				tz: "Asia/Shanghai",
				day: "2026-12-02",
				event: "bedtime",
				note: "晚睡",
				backfilled: true,
			},
			{
				id: "s1",
				kind: "event",
				ts: "2026-12-02T21:00:00+08:00",
				tz: "Asia/Shanghai",
				day: "2026-12-02",
				event: "shower_start",
				note: "",
				backfilled: false,
			},
			{
				id: "s2",
				kind: "event",
				ts: "2026-12-02T21:45:00+08:00",
				tz: "Asia/Shanghai",
				day: "2026-12-02",
				event: "shower_end",
				note: "",
				backfilled: false,
			},
		];

		// 1. Single-event trend chart
		const trendHost = new FakeElement("div");
		const trend = computeEventTrend(records, "2026-12-01", "2026-12-03", "bedtime", "last");
		let clickedRecordId = "";
		renderEventTrendChart(
			trendHost as unknown as HTMLElement,
			trend,
			eventsById.get("bedtime"),
			null,
			(pt) => {
				clickedRecordId = pt.record.id;
			}
		);
		assert.equal(trendHost.findAll("svg").length, 1);
		assert.equal(trendHost.findAll("polyline").length, 1);
		const hitTargets = trendHost
			.findAll("circle")
			.filter((c) => c.attrs.get("class") === "al-hit-target");
		assert.equal(hitTargets.length, 2);
		hitTargets[1].listeners.get("click")?.[0]();
		assert.equal(clickedRecordId, "e2");

		// 2. Duration chart
		const durHost = new FakeElement("div");
		const durTrend = computePairDurationTrend(
			records,
			"2026-12-01",
			"2026-12-03",
			cfg.pairs[0]
		);
		let clickedDay = "";
		renderDurationTrendChart(
			durHost as unknown as HTMLElement,
			durTrend,
			null,
			(d) => {
				clickedDay = d.day;
			}
		);
		const durHits = durHost
			.findAll("rect")
			.filter((r) => r.attrs.get("class") === "al-hit-target");
		assert.equal(durHits.length, 1);
		durHits[0].listeners.get("click")?.[0]();
		assert.equal(clickedDay, "2026-12-02");

		// 3. Daily timeline chart
		const tlHost = new FakeElement("div");
		const timeline = computeDailyTimeline(records, "2026-12-01", "2026-12-03");
		renderDailyTimelineChart(
			tlHost as unknown as HTMLElement,
			timeline,
			eventsById,
			null,
			() => undefined
		);
		assert.equal(tlHost.findAll("svg").length, 1);
		assert.equal(
			tlHost.findAll("circle").filter((c) => c.attrs.get("class") === "al-hit-target").length,
			4
		);
	} finally {
		restore();
	}
});
