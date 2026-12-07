import type {
	DailyTimelineResult,
	DurationTrendDay,
	DurationTrendResult,
	EventTrendPoint,
	EventTrendResult,
} from "./analytics.ts";
import type { EventDefinition } from "./types.ts";
import {
	formatDurationMinutes,
	formatRelativeHours,
	formatShortDay,
	formatShortDayWithWeekday,
} from "./time.ts";

const SVG_NS = "http://www.w3.org/2000/svg";

function svgEl(
	tag: string,
	attrs: Record<string, string | number> = {},
	text?: string
): SVGElement {
	const el = document.createElementNS(SVG_NS, tag);
	for (const [k, v] of Object.entries(attrs)) {
		el.setAttribute(k, String(v));
	}
	if (text !== undefined) {
		el.textContent = text;
	}
	return el;
}

function chooseTickStep(span: number, targetTicks: number): number {
	const rough = span / Math.max(1, targetTicks);
	const candidates = [0.25, 0.5, 1, 2, 3, 4, 6, 10, 15, 30, 60, 120, 180, 240];
	for (const c of candidates) {
		if (c >= rough) return c;
	}
	return Math.ceil(rough / 60) * 60;
}

function chooseXTickIndices(total: number, maxTicks: number): number[] {
	if (total <= 0) return [];
	if (total <= maxTicks) {
		return Array.from({ length: total }, (_, i) => i);
	}
	const step = Math.ceil((total - 1) / (maxTicks - 1));
	const indices: number[] = [];
	for (let i = 0; i < total; i += step) {
		indices.push(i);
	}
	if (indices[indices.length - 1] !== total - 1) {
		indices.push(total - 1);
	}
	return indices;
}

export function renderEventTrendChart(
	container: HTMLElement,
	trend: EventTrendResult,
	eventDef: EventDefinition | undefined,
	selectedRecordId: string | null,
	onSelectPoint: (point: EventTrendPoint) => void
): void {
	container.textContent = "";

	const allVisiblePoints: EventTrendPoint[] = [];
	if (trend.mode === "all") {
		for (const d of trend.days) {
			for (const pt of d.allPoints) allVisiblePoints.push(pt);
		}
	} else {
		for (const d of trend.days) {
			if (d.primaryRecord && d.primaryHours !== null) {
				allVisiblePoints.push({
					day: d.day,
					record: d.primaryRecord,
					relativeHours: d.primaryHours,
				});
			}
		}
	}

	if (allVisiblePoints.length === 0) {
		const empty = document.createElement("div");
		empty.className = "al-chart-empty";
		empty.textContent = "该时间范围内暂无记录";
		container.appendChild(empty);
		return;
	}

	const width = 560;
	const height = 220;
	const padL = 52;
	const padR = 16;
	const padT = 16;
	const padB = 28;
	const plotW = width - padL - padR;
	const plotH = height - padT - padB;

	const values = allVisiblePoints.map((p) => p.relativeHours);
	let minY = Math.min(...values);
	let maxY = Math.max(...values);
	if (maxY - minY < 1) {
		const mid = (minY + maxY) / 2;
		minY = Math.floor((mid - 1) * 2) / 2;
		maxY = Math.ceil((mid + 1) * 2) / 2;
	} else {
		const pad = (maxY - minY) * 0.14;
		minY = Math.floor((minY - pad) * 2) / 2;
		maxY = Math.ceil((maxY + pad) * 2) / 2;
	}

	const dayCount = trend.days.length;
	const xForIdx = (idx: number): number =>
		dayCount <= 1 ? padL + plotW / 2 : padL + (idx / (dayCount - 1)) * plotW;
	const yForVal = (val: number): number =>
		padT + ((maxY - val) / Math.max(0.001, maxY - minY)) * plotH;

	const accent = eventDef?.color ?? "var(--interactive-accent)";
	const svg = svgEl("svg", {
		viewBox: `0 0 ${width} ${height}`,
		class: "al-svg-chart",
		role: "img",
		"aria-label": `${eventDef?.label ?? trend.eventId} 时间趋势图`,
	});

	// Horizontal gridlines & Y-axis labels
	const yStep = chooseTickStep(maxY - minY, 4);
	const firstTick = Math.ceil(minY / yStep) * yStep;
	for (let yVal = firstTick; yVal <= maxY + 1e-6; yVal += yStep) {
		const y = yForVal(yVal);
		svg.appendChild(
			svgEl("line", {
				x1: padL,
				y1: y,
				x2: width - padR,
				y2: y,
				class: "al-grid-line",
			})
		);
		svg.appendChild(
			svgEl(
				"text",
				{
					x: padL - 8,
					y: y + 4,
					"text-anchor": "end",
					class: "al-axis-label",
				},
				formatRelativeHours(yVal, "compact")
			)
		);
	}

	// Midnight reference line if 24:00 lies inside range
	if (minY < 24 && maxY > 24) {
		const y24 = yForVal(24);
		svg.appendChild(
			svgEl("line", {
				x1: padL,
				y1: y24,
				x2: width - padR,
				y2: y24,
				class: "al-midnight-line",
			})
		);
	}

	// Mean dashed line
	if (trend.stats.meanHours !== null) {
		const yMean = yForVal(trend.stats.meanHours);
		svg.appendChild(
			svgEl("line", {
				x1: padL,
				y1: yMean,
				x2: width - padR,
				y2: yMean,
				stroke: accent,
				class: "al-mean-line",
			})
		);
	}

	// X-axis date ticks
	const xTicks = chooseXTickIndices(dayCount, 6);
	for (const idx of xTicks) {
		const x = xForIdx(idx);
		svg.appendChild(
			svgEl(
				"text",
				{
					x,
					y: height - 8,
					"text-anchor": "middle",
					class: "al-axis-label",
				},
				formatShortDay(trend.days[idx].day)
			)
		);
	}

	// Connected polyline segments (breaking cleanly across missing days) in first/last mode
	if (trend.mode !== "all") {
		let currentSeg: string[] = [];
		const flushSeg = (): void => {
			if (currentSeg.length >= 2) {
				svg.appendChild(
					svgEl("polyline", {
						points: currentSeg.join(" "),
						fill: "none",
						stroke: accent,
						"stroke-width": 2.2,
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
					})
				);
			}
			currentSeg = [];
		};
		trend.days.forEach((d, idx) => {
			if (d.primaryHours === null) {
				flushSeg();
			} else {
				currentSeg.push(`${xForIdx(idx).toFixed(1)},${yForVal(d.primaryHours).toFixed(1)}`);
			}
		});
		flushSeg();
	}

	// Points with generous touch hit areas
	trend.days.forEach((d, idx) => {
		const pts =
			trend.mode === "all"
				? d.allPoints
				: d.primaryRecord && d.primaryHours !== null
					? [{ day: d.day, record: d.primaryRecord, relativeHours: d.primaryHours }]
					: [];

		const cx = xForIdx(idx);
		for (const pt of pts) {
			const cy = yForVal(pt.relativeHours);
			const isSelected = selectedRecordId === pt.record.id;
			const g = svgEl("g", { class: "al-point-group" });
			g.appendChild(
				svgEl("circle", {
					cx,
					cy,
					r: isSelected ? 6.5 : 4.5,
					fill: pt.record.backfilled ? "var(--background-primary)" : accent,
					stroke: accent,
					"stroke-width": isSelected ? 3 : 2,
					class: isSelected ? "al-dot al-dot-selected" : "al-dot",
				})
			);
			const hit = svgEl("circle", {
				cx,
				cy,
				r: 14,
				fill: "transparent",
				class: "al-hit-target",
			});
			hit.addEventListener("click", () => onSelectPoint(pt));
			g.appendChild(hit);
			svg.appendChild(g);
		}
	});

	container.appendChild(svg);
}

export function renderDurationTrendChart(
	container: HTMLElement,
	trend: DurationTrendResult,
	selectedDay: string | null,
	onSelectDay: (day: DurationTrendDay) => void
): void {
	container.textContent = "";

	const validDays = trend.days.filter((d) => d.durationMinutes !== null);
	if (validDays.length === 0) {
		const empty = document.createElement("div");
		empty.className = "al-chart-empty";
		empty.textContent = "该时间范围内暂无完整配对记录";
		container.appendChild(empty);
		return;
	}

	const width = 560;
	const height = 210;
	const padL = 52;
	const padR = 16;
	const padT = 16;
	const padB = 28;
	const plotW = width - padL - padR;
	const plotH = height - padT - padB;

	const vals = validDays.map((d) => d.durationMinutes as number);
	const rawMax = Math.max(...vals);
	const maxY = Math.max(30, Math.ceil((rawMax * 1.15) / 15) * 15);
	const minY = 0;

	const dayCount = trend.days.length;
	const slotW = plotW / Math.max(1, dayCount);
	const barW = Math.max(4, Math.min(26, slotW * 0.62));
	const xCenter = (idx: number): number => padL + (idx + 0.5) * slotW;
	const yForVal = (val: number): number =>
		padT + ((maxY - val) / Math.max(1, maxY - minY)) * plotH;

	const svg = svgEl("svg", {
		viewBox: `0 0 ${width} ${height}`,
		class: "al-svg-chart",
		role: "img",
		"aria-label": `${trend.pair.label} 趋势图`,
	});

	const yStep = chooseTickStep(maxY, 4);
	for (let v = 0; v <= maxY + 1e-6; v += yStep) {
		const y = yForVal(v);
		svg.appendChild(
			svgEl("line", {
				x1: padL,
				y1: y,
				x2: width - padR,
				y2: y,
				class: "al-grid-line",
			})
		);
		svg.appendChild(
			svgEl(
				"text",
				{
					x: padL - 8,
					y: y + 4,
					"text-anchor": "end",
					class: "al-axis-label",
				},
				formatDurationMinutes(v)
			)
		);
	}

	if (trend.stats.meanMinutes !== null) {
		const yMean = yForVal(trend.stats.meanMinutes);
		svg.appendChild(
			svgEl("line", {
				x1: padL,
				y1: yMean,
				x2: width - padR,
				y2: yMean,
				stroke: "var(--interactive-accent)",
				class: "al-mean-line",
			})
		);
	}

	const xTicks = chooseXTickIndices(dayCount, 6);
	for (const idx of xTicks) {
		svg.appendChild(
			svgEl(
				"text",
				{
					x: xCenter(idx),
					y: height - 8,
					"text-anchor": "middle",
					class: "al-axis-label",
				},
				formatShortDay(trend.days[idx].day)
			)
		);
	}

	const baseY = yForVal(0);
	trend.days.forEach((d, idx) => {
		if (d.durationMinutes === null) return;
		const cx = xCenter(idx);
		const topY = yForVal(d.durationMinutes);
		const h = Math.max(2, baseY - topY);
		const isSelected = selectedDay === d.day;

		const g = svgEl("g", { class: "al-point-group" });
		g.appendChild(
			svgEl("rect", {
				x: cx - barW / 2,
				y: topY,
				width: barW,
				height: h,
				rx: Math.min(4, barW / 2),
				class: isSelected ? "al-bar al-bar-selected" : "al-bar",
			})
		);
		const hit = svgEl("rect", {
			x: cx - Math.max(barW / 2, 12),
			y: padT,
			width: Math.max(barW, 24),
			height: plotH,
			fill: "transparent",
			class: "al-hit-target",
		});
		hit.addEventListener("click", () => onSelectDay(d));
		g.appendChild(hit);
		svg.appendChild(g);
	});

	container.appendChild(svg);
}

export function renderDailyTimelineChart(
	container: HTMLElement,
	timeline: DailyTimelineResult,
	eventsById: Map<string, EventDefinition>,
	selectedRecordId: string | null,
	onSelectPoint: (point: EventTrendPoint) => void
): void {
	container.textContent = "";

	const hasAnyPoint = timeline.rows.some((r) => r.points.length > 0);
	if (!hasAnyPoint) {
		const empty = document.createElement("div");
		empty.className = "al-chart-empty";
		empty.textContent = "该时间范围内暂无打卡记录";
		container.appendChild(empty);
		return;
	}

	const rowH = 28;
	const padL = 78;
	const padR = 16;
	const padT = 24;
	const padB = 12;
	const width = 560;
	const height = padT + timeline.rows.length * rowH + padB;
	const plotW = width - padL - padR;

	const span = Math.max(1, timeline.maxHour - timeline.minHour);
	const xForHour = (h: number): number => padL + ((h - timeline.minHour) / span) * plotW;

	const svg = svgEl("svg", {
		viewBox: `0 0 ${width} ${height}`,
		class: "al-svg-chart al-svg-timeline",
		role: "img",
		"aria-label": "日内全事件时间轴",
	});

	// Vertical hour gridlines + top labels
	const xStep = chooseTickStep(span, 6);
	const firstTick = Math.ceil(timeline.minHour / xStep) * xStep;
	for (let h = firstTick; h <= timeline.maxHour + 1e-6; h += xStep) {
		const x = xForHour(h);
		svg.appendChild(
			svgEl("line", {
				x1: x,
				y1: padT - 4,
				x2: x,
				y2: height - padB,
				class: h === 24 ? "al-midnight-line" : "al-grid-line",
			})
		);
		svg.appendChild(
			svgEl(
				"text",
				{
					x,
					y: 14,
					"text-anchor": "middle",
					class: "al-axis-label",
				},
				formatRelativeHours(h, "compact")
			)
		);
	}

	// Highlight 24:00 midnight line even if not on step tick
	if (timeline.minHour < 24 && timeline.maxHour > 24 && (24 - firstTick) % xStep !== 0) {
		const x24 = xForHour(24);
		svg.appendChild(
			svgEl("line", {
				x1: x24,
				y1: padT - 4,
				x2: x24,
				y2: height - padB,
				class: "al-midnight-line",
			})
		);
	}

	timeline.rows.forEach((row, idx) => {
		const cy = padT + idx * rowH + rowH / 2;

		svg.appendChild(
			svgEl(
				"text",
				{
					x: padL - 8,
					y: cy + 4,
					"text-anchor": "end",
					class: "al-axis-label",
				},
				formatShortDayWithWeekday(row.day)
			)
		);

		svg.appendChild(
			svgEl("line", {
				x1: padL,
				y1: cy,
				x2: width - padR,
				y2: cy,
				class: "al-swimlane-track",
			})
		);

		for (const pt of row.points) {
			const cx = xForHour(pt.relativeHours);
			const def = eventsById.get(pt.record.event);
			const color = def?.color ?? "var(--interactive-accent)";
			const isSelected = selectedRecordId === pt.record.id;

			const g = svgEl("g", { class: "al-point-group" });
			g.appendChild(
				svgEl("circle", {
					cx,
					cy,
					r: isSelected ? 6.5 : 4.8,
					fill: pt.record.backfilled ? "var(--background-primary)" : color,
					stroke: color,
					"stroke-width": isSelected ? 3 : 2,
				})
			);
			const hit = svgEl("circle", {
				cx,
				cy,
				r: 12,
				fill: "transparent",
				class: "al-hit-target",
			});
			hit.addEventListener("click", () =>
				onSelectPoint({
					day: row.day,
					record: pt.record,
					relativeHours: pt.relativeHours,
				})
			);
			g.appendChild(hit);
			svg.appendChild(g);
		}
	});

	container.appendChild(svg);
}
