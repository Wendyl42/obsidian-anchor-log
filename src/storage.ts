import { createDefaultConfig, EVENT_COLOR_PALETTE } from "./types.ts";
import type {
	AnchorConfig,
	DayNoteRecord,
	DurationPair,
	EventDefinition,
	EventRecord,
	MonthlyLogData,
} from "./types.ts";
import { formatLocalIso, isValidCalendarDate, parseLocalWallClock } from "./time.ts";

const JSON_BLOCK_RE = /```json\s*\n([\s\S]*?)\n```/i;
const JSONL_BLOCK_RE = /```jsonl\s*\n([\s\S]*?)\n```/i;

function escapeMarkdownCell(text: string): string {
	return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
}

function sanitizeEventDefinition(raw: unknown, fallbackOrder: number): EventDefinition | null {
	if (!raw || typeof raw !== "object") return null;
	const obj = raw as Record<string, unknown>;
	const id = typeof obj.id === "string" ? obj.id.trim() : "";
	const label = typeof obj.label === "string" ? obj.label.trim() : "";
	if (!id || !label) return null;

	return {
		id,
		label,
		description: typeof obj.description === "string" ? obj.description : "",
		color:
			typeof obj.color === "string" && obj.color.trim()
				? obj.color.trim()
				: EVENT_COLOR_PALETTE[fallbackOrder % EVENT_COLOR_PALETTE.length],
		multi: Boolean(obj.multi),
		order: typeof obj.order === "number" && Number.isFinite(obj.order) ? obj.order : fallbackOrder,
		archived: Boolean(obj.archived),
	};
}

function sanitizeDurationPair(raw: unknown): DurationPair | null {
	if (!raw || typeof raw !== "object") return null;
	const obj = raw as Record<string, unknown>;
	const id = typeof obj.id === "string" ? obj.id.trim() : "";
	const label = typeof obj.label === "string" ? obj.label.trim() : "";
	const startEventId = typeof obj.startEventId === "string" ? obj.startEventId.trim() : "";
	const endEventId = typeof obj.endEventId === "string" ? obj.endEventId.trim() : "";
	if (!id || !label || !startEventId || !endEventId) return null;

	return {
		id,
		label,
		startEventId,
		endEventId,
		crossDay: Boolean(obj.crossDay),
		description: typeof obj.description === "string" ? obj.description : "",
	};
}

export function normalizeConfig(raw: unknown): AnchorConfig {
	const defaults = createDefaultConfig();
	if (!raw || typeof raw !== "object") return defaults;
	const obj = raw as Record<string, unknown>;

	const cutoffRaw = typeof obj.dayCutoffHour === "number" ? obj.dayCutoffHour : defaults.dayCutoffHour;
	const dayCutoffHour = Math.max(0, Math.min(12, Math.trunc(cutoffRaw)));

	const seenEventIds = new Set<string>();
	const events: EventDefinition[] = [];
	if (Array.isArray(obj.events)) {
		for (let i = 0; i < obj.events.length; i++) {
			const parsed = sanitizeEventDefinition(obj.events[i], i);
			if (parsed && !seenEventIds.has(parsed.id)) {
				seenEventIds.add(parsed.id);
				events.push(parsed);
			}
		}
	}
	events.sort((a, b) => a.order - b.order);
	events.forEach((ev, idx) => {
		ev.order = idx;
	});

	const seenPairIds = new Set<string>();
	const pairs: DurationPair[] = [];
	if (Array.isArray(obj.pairs)) {
		for (const item of obj.pairs) {
			const parsed = sanitizeDurationPair(item);
			if (parsed && !seenPairIds.has(parsed.id)) {
				seenPairIds.add(parsed.id);
				pairs.push(parsed);
			}
		}
	}

	return {
		schema: 1,
		dayCutoffHour,
		events: events.length > 0 ? events : defaults.events,
		pairs: Array.isArray(obj.pairs) ? pairs : defaults.pairs,
	};
}

export function parseConfigMarkdown(content: string): AnchorConfig | null {
	const match = JSON_BLOCK_RE.exec(content);
	if (!match) return null;
	try {
		const parsed: unknown = JSON.parse(match[1]);
		return normalizeConfig(parsed);
	} catch {
		return null;
	}
}

export function serializeConfigMarkdown(
	config: AnchorConfig,
	updatedTs: string = formatLocalIso()
): string {
	const normalized = normalizeConfig(config);
	const activeEvents = normalized.events.filter((e) => !e.archived);
	const archivedEvents = normalized.events.filter((e) => e.archived);

	const lines: string[] = [
		"---",
		"type: anchor-log-config",
		"schema: 1",
		`updated: ${updatedTs}`,
		"---",
		"",
		"# Anchor Log 配置与事件定义",
		"",
		"> 本文件由 Anchor Log 插件自动维护，同时供 AI Agent 阅读各事件的定义口径。请勿手动修改已有事件的 `id`。",
		"",
		`- 逻辑日换日时间：\`${String(normalized.dayCutoffHour).padStart(2, "0")}:00\`（此前发生的凌晨记录默认归入前一日）`,
		"",
		"## 活跃事件定义",
		"",
		"| id | 名称 | 多次/日 | 定义说明 |",
		"| :--- | :--- | :---: | :--- |",
	];

	for (const ev of activeEvents) {
		lines.push(
			`| \`${escapeMarkdownCell(ev.id)}\` | ${escapeMarkdownCell(ev.label)} | ${ev.multi ? "是" : "否"} | ${escapeMarkdownCell(ev.description || "—")} |`
		);
	}

	if (archivedEvents.length > 0) {
		lines.push("", "## 已归档事件", "");
		for (const ev of archivedEvents) {
			lines.push(
				`- \`${ev.id}\`（${ev.label}）：${ev.description || "无说明"}`
			);
		}
	}

	if (normalized.pairs.length > 0) {
		lines.push(
			"",
			"## 配对耗时指标",
			"",
			"| id | 名称 | 起止事件 | 跨日 | 说明 |",
			"| :--- | :--- | :--- | :---: | :--- |"
		);
		for (const pair of normalized.pairs) {
			lines.push(
				`| \`${escapeMarkdownCell(pair.id)}\` | ${escapeMarkdownCell(pair.label)} | \`${pair.startEventId}\` → \`${pair.endEventId}\` | ${pair.crossDay ? "是" : "否"} | ${escapeMarkdownCell(pair.description || "—")} |`
			);
		}
	}

	lines.push(
		"",
		"## 月度日志格式（供 AI Agent 解析）",
		"",
		"- 同目录下按逻辑日所属月份分片存储为 `YYYY-MM.md`，正文中的 `jsonl` 代码块每行一条独立 JSON 记录（`kind: \"event\"` 为事件打卡，`kind: \"day_note\"` 为当日备注）。",
		"- `day`：归属逻辑日（`YYYY-MM-DD`，已按换日时间处理；凌晨晚睡归前一日），按天聚合时请以 `day` 为准。",
		"- `ts` / `tz`：`ts` 为带记录当时本地偏移的 ISO 绝对时间（如 `2026-12-08T00:35:00+08:00`），`tz` 为 IANA 时区。统计作息时间点按 `ts` 当地挂钟时间（跨午夜相对 `day` 可记为 `24+h`），计算两事件耗时按 `ts` 绝对时间戳相减。",
		"- `event`：对应上表稳定 `id`；`note` 为事件/当日备注；`backfilled: true` 表示事后补记或手动回溯改时。",
		"- 若因同步合并出现重复 `id`（或同日多条 `day_note`），以 `updated` 最新者为准；建议只读分析，勿手动修改数据文件。",
		"",
		"## 原始配置（插件读写源）",
		"",
		"```json",
		JSON.stringify(normalized, null, 2),
		"```",
		""
	);

	return lines.join("\n");
}

function compareTimestampString(a: string | undefined, b: string | undefined): number {
	const ta = a ? Date.parse(a) : Number.NaN;
	const tb = b ? Date.parse(b) : Number.NaN;
	if (Number.isFinite(ta) && Number.isFinite(tb)) return ta - tb;
	if (Number.isFinite(ta)) return 1;
	if (Number.isFinite(tb)) return -1;
	return 0;
}

function parseEventRecord(obj: Record<string, unknown>): EventRecord | null {
	const id = typeof obj.id === "string" ? obj.id.trim() : "";
	const ts = typeof obj.ts === "string" ? obj.ts.trim() : "";
	const day = typeof obj.day === "string" ? obj.day.trim() : "";
	const event = typeof obj.event === "string" ? obj.event.trim() : "";
	if (!id || !ts || !day || !event) return null;
	if (!parseLocalWallClock(ts) || !isValidCalendarDate(day)) return null;

	const record: EventRecord = {
		id,
		kind: "event",
		ts,
		tz: typeof obj.tz === "string" && obj.tz.trim() ? obj.tz.trim() : "UTC",
		day,
		event,
		note: typeof obj.note === "string" ? obj.note : "",
		backfilled: Boolean(obj.backfilled),
	};
	if (typeof obj.updated === "string" && obj.updated.trim()) {
		record.updated = obj.updated.trim();
	}
	return record;
}

function parseDayNoteRecord(obj: Record<string, unknown>): DayNoteRecord | null {
	const day = typeof obj.day === "string" ? obj.day.trim() : "";
	if (!day || !isValidCalendarDate(day)) return null;
	const id = typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : `day_${day}`;
	const note = typeof obj.note === "string" ? obj.note : "";
	const updated =
		typeof obj.updated === "string" && obj.updated.trim()
			? obj.updated.trim()
			: `${day}T00:00:00+00:00`;
	return {
		id,
		kind: "day_note",
		day,
		note,
		updated,
	};
}

/**
 * Parse a monthly YYYY-MM.md log file.
 * Resilient to Obsidian Sync diff-match-patch merges (deduplicates by id/day, skips malformed lines).
 */
export function parseMonthlyMarkdown(content: string): MonthlyLogData {
	const eventMap = new Map<string, EventRecord>();
	const dayNotes = new Map<string, DayNoteRecord>();
	let malformedLines = 0;

	const match = JSONL_BLOCK_RE.exec(content);
	const body = match ? match[1] : "";
	if (!body.trim()) {
		return { events: [], dayNotes, malformedLines: 0 };
	}

	const rawLines = body.split(/\r?\n/);
	for (const rawLine of rawLines) {
		const trimmed = rawLine.trim();
		if (!trimmed) continue;

		let parsed: unknown;
		try {
			parsed = JSON.parse(trimmed);
		} catch {
			malformedLines += 1;
			continue;
		}
		if (!parsed || typeof parsed !== "object") {
			malformedLines += 1;
			continue;
		}

		const obj = parsed as Record<string, unknown>;
		if (obj.kind === "day_note") {
			const rec = parseDayNoteRecord(obj);
			if (!rec) {
				malformedLines += 1;
				continue;
			}
			const existing = dayNotes.get(rec.day);
			if (!existing || compareTimestampString(rec.updated, existing.updated) >= 0) {
				if (rec.note.trim()) {
					dayNotes.set(rec.day, rec);
				} else {
					dayNotes.delete(rec.day);
				}
			}
		} else if (obj.kind === "event" || typeof obj.event === "string") {
			const rec = parseEventRecord(obj);
			if (!rec) {
				malformedLines += 1;
				continue;
			}
			const existing = eventMap.get(rec.id);
			if (!existing || compareTimestampString(rec.updated, existing.updated) >= 0) {
				eventMap.set(rec.id, rec);
			}
		} else {
			malformedLines += 1;
		}
	}

	const events = Array.from(eventMap.values()).sort((a, b) => {
		const pa = parseLocalWallClock(a.ts);
		const pb = parseLocalWallClock(b.ts);
		const diff = (pa?.epochMs ?? 0) - (pb?.epochMs ?? 0);
		if (diff !== 0) return diff;
		return a.id.localeCompare(b.id);
	});

	return { events, dayNotes, malformedLines };
}

export function serializeMonthlyMarkdown(
	monthKey: string,
	events: EventRecord[],
	dayNotes: Map<string, DayNoteRecord>
): string {
	const sortedEvents = [...events].sort((a, b) => {
		const pa = parseLocalWallClock(a.ts);
		const pb = parseLocalWallClock(b.ts);
		const diff = (pa?.epochMs ?? 0) - (pb?.epochMs ?? 0);
		if (diff !== 0) return diff;
		return a.id.localeCompare(b.id);
	});

	const sortedDayNotes = Array.from(dayNotes.values())
		.filter((n) => n.note.trim().length > 0)
		.sort((a, b) => a.day.localeCompare(b.day));

	const jsonlLines: string[] = [];
	for (const ev of sortedEvents) {
		jsonlLines.push(JSON.stringify(ev));
	}
	for (const dn of sortedDayNotes) {
		jsonlLines.push(JSON.stringify(dn));
	}

	const lines: string[] = [
		"---",
		"type: anchor-log-data",
		`month: ${monthKey}`,
		"schema: 1",
		"---",
		"",
		"```jsonl",
		...jsonlLines,
		"```",
		"",
	];

	return lines.join("\n");
}

export function generateRecordId(prefix = "evt"): string {
	const timePart = Date.now().toString(36);
	const randPart = Math.random().toString(36).slice(2, 8);
	return `${prefix}_${timePart}_${randPart}`;
}

export function slugifyEventId(label: string, existingIds: Set<string>): string {
	const ascii = label
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "_")
		.replace(/^_+|_+$/g, "");
	const base = ascii || "event";
	if (!existingIds.has(base)) return base;
	let idx = 2;
	while (existingIds.has(`${base}_${idx}`)) {
		idx += 1;
	}
	return `${base}_${idx}`;
}
