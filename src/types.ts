export interface EventDefinition {
	/** Stable identifier that never changes on rename. */
	id: string;
	/** User-facing display label shown on buttons and charts. */
	label: string;
	/** Human & Agent-readable definition explaining the exact boundary of this event. */
	description: string;
	/** Hex accent color used on buttons and timeline dots. */
	color: string;
	/** Hint that this event commonly occurs multiple times per day (e.g. meals). */
	multi: boolean;
	/** Display order in the fixed check-in grid. */
	order: number;
	/** Archived events are hidden from check-in buttons while preserving historical charts. */
	archived: boolean;
}

export interface DurationPair {
	/** Stable identifier for the duration metric. */
	id: string;
	/** User-facing metric name (e.g. "洗澡耗时"). */
	label: string;
	/** Start anchor event id. */
	startEventId: string;
	/** End anchor event id. */
	endEventId: string;
	/**
	 * When true, pairs previous logical day's last startEventId with current logical day's first endEventId
	 * (e.g. bedtime -> next day wake_up).
	 */
	crossDay: boolean;
	/** Human & Agent-readable description of this derived duration. */
	description: string;
}

export interface AnchorConfig {
	schema: 1;
	/** Logical day cutoff hour in local wall-clock time (0..8, default 4 => 04:00). */
	dayCutoffHour: number;
	events: EventDefinition[];
	pairs: DurationPair[];
}

export interface EventRecord {
	id: string;
	kind: "event";
	/** Real absolute timestamp with local timezone offset, e.g. 2026-12-08T00:35:10+08:00. */
	ts: string;
	/** System IANA timezone captured at record time, e.g. Asia/Shanghai or America/New_York. */
	tz: string;
	/** Logical day (YYYY-MM-DD) this anchor belongs to. */
	day: string;
	/** Stable EventDefinition.id. */
	event: string;
	/** Optional short event-level note explaining context/anomalies. */
	note: string;
	/** True when backfilled or time-edited rather than tapped live. */
	backfilled: boolean;
	/** Optional last-modified ISO timestamp used for deterministic merge/dedup. */
	updated?: string;
}

export interface DayNoteRecord {
	id: string;
	kind: "day_note";
	/** Logical day (YYYY-MM-DD). */
	day: string;
	/** Optional short day-level context note. */
	note: string;
	updated: string;
}

export type LogRecord = EventRecord | DayNoteRecord;

export interface MonthlyLogData {
	events: EventRecord[];
	dayNotes: Map<string, DayNoteRecord>;
	malformedLines: number;
}

export interface LocalPluginSettings {
	/** Vault-relative folder storing config.md and YYYY-MM.md files. */
	dataDir: string;
}

export type TrendAggregationMode = "last" | "first" | "all";
export type StatsRangeKey = "7d" | "14d" | "30d" | "all";

export const DEFAULT_DATA_DIR = "_DATA/behavior-log";

export const DEFAULT_LOCAL_SETTINGS: LocalPluginSettings = {
	dataDir: DEFAULT_DATA_DIR,
};

export const EVENT_COLOR_PALETTE: readonly string[] = [
	"#f59e0b",
	"#10b981",
	"#3b82f6",
	"#6366f1",
	"#14b8a6",
	"#ef4444",
	"#06b6d4",
	"#0ea5e9",
	"#8b5cf6",
	"#ec4899",
	"#84cc16",
	"#f97316",
];

export function createDefaultConfig(): AnchorConfig {
	return {
		schema: 1,
		dayCutoffHour: 4,
		events: [
			{
				id: "wake_up",
				label: "起床",
				description: "按双脚下床算，不含醒后在床上刷手机",
				color: "#f59e0b",
				multi: false,
				order: 0,
				archived: false,
			},
			{
				id: "leave_home",
				label: "出门",
				description: "正式离开住处出门的时间",
				color: "#10b981",
				multi: false,
				order: 1,
				archived: false,
			},
			{
				id: "arrive_library",
				label: "到图书馆",
				description: "到达图书馆并落座的时间",
				color: "#3b82f6",
				multi: false,
				order: 2,
				archived: false,
			},
			{
				id: "leave_library",
				label: "离开图书馆",
				description: "收拾完毕从图书馆撤离的时间",
				color: "#6366f1",
				multi: false,
				order: 3,
				archived: false,
			},
			{
				id: "arrive_home",
				label: "到家",
				description: "回到住处进门的时间",
				color: "#14b8a6",
				multi: false,
				order: 4,
				archived: false,
			},
			{
				id: "meal_end",
				label: "饭毕",
				description: "每顿饭结束的时间，一天可记录多次",
				color: "#ef4444",
				multi: true,
				order: 5,
				archived: false,
			},
			{
				id: "shower_start",
				label: "洗澡开始",
				description: "准备开始洗澡进浴室的时间",
				color: "#06b6d4",
				multi: false,
				order: 6,
				archived: false,
			},
			{
				id: "shower_end",
				label: "洗完吹干",
				description: "洗完澡并吹完头发完全结束的时间",
				color: "#0ea5e9",
				multi: false,
				order: 7,
				archived: false,
			},
			{
				id: "bedtime",
				label: "上床",
				description: "放下手机准备关灯睡觉的时间",
				color: "#8b5cf6",
				multi: false,
				order: 8,
				archived: false,
			},
		],
		pairs: [
			{
				id: "shower_duration",
				label: "洗澡耗时",
				startEventId: "shower_start",
				endEventId: "shower_end",
				crossDay: false,
				description: "从开始洗澡到吹完头发结束的总时长",
			},
			{
				id: "library_duration",
				label: "在馆时长",
				startEventId: "arrive_library",
				endEventId: "leave_library",
				crossDay: false,
				description: "到达图书馆至离开图书馆的停留时长",
			},
			{
				id: "time_in_bed",
				label: "估算在床时长",
				startEventId: "bedtime",
				endEventId: "wake_up",
				crossDay: true,
				description: "前一逻辑日上床到当日逻辑日起床（下床）的估算时长",
			},
		],
	};
}
