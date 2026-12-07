import { ItemView, Notice, setIcon } from "obsidian";
import type { WorkspaceLeaf } from "obsidian";
import type {
	AnchorConfig,
	DurationPair,
	EventDefinition,
	EventRecord,
	MonthlyLogData,
	StatsRangeKey,
	TrendAggregationMode,
} from "./types.ts";
import type { AnchorRepository } from "./repository.ts";
import {
	computeDailyTimeline,
	computeEventTrend,
	computePairDurationTrend,
} from "./analytics.ts";
import type { DurationTrendDay, EventTrendPoint } from "./analytics.ts";
import {
	renderDailyTimelineChart,
	renderDurationTrendChart,
	renderEventTrendChart,
} from "./charts.ts";
import {
	DurationPairModal,
	EventDefinitionModal,
	EventRecordModal,
} from "./modals.ts";
import { generateRecordId } from "./storage.ts";
import {
	addCalendarDays,
	formatDayWithWeekday,
	formatDurationMinutes,
	formatLocalIso,
	formatRelativeHours,
	formatWallClockHHMM,
	getCurrentLogicalDate,
	getMonthKey,
	getSystemTimeZone,
	shiftTimestampMinutes,
	wallClockHoursRelativeToDay,
} from "./time.ts";

export const ANCHOR_LOG_VIEW_TYPE = "anchor-log-view";

type ViewTab = "log" | "stats" | "config";

interface ToastState {
	record: EventRecord;
	label: string;
}

export class AnchorLogView extends ItemView {
	private repo: AnchorRepository;
	private config: AnchorConfig | null = null;
	private activeTab: ViewTab = "log";

	// Check-in tab state
	private selectedDay = "";
	private followingToday = true;
	private lastTapByEvent: Map<string, number> = new Map();
	private toast: ToastState | null = null;
	private toastTimer: number | null = null;
	private toastEl: HTMLElement | null = null;

	// Stats tab state
	private statsRange: StatsRangeKey = "14d";
	private selectedEventId: string | null = null;
	private eventTrendMode: TrendAggregationMode = "last";
	private selectedPairId: string | null = null;
	private hiddenTimelineEvents: Set<string> = new Set();
	private inspectedEventPoint: EventTrendPoint | null = null;
	private inspectedDurationDay: DurationTrendDay | null = null;
	private inspectedTimelinePoint: EventTrendPoint | null = null;

	private visibilityHandler: () => void;
	private renderSeq = 0;

	constructor(leaf: WorkspaceLeaf, repo: AnchorRepository) {
		super(leaf);
		this.repo = repo;
		this.visibilityHandler = () => {
			if (!document.hidden && this.followingToday && this.config) {
				const today = getCurrentLogicalDate(new Date(), this.config.dayCutoffHour);
				if (today !== this.selectedDay) {
					this.selectedDay = today;
					void this.refresh();
				}
			}
		};
	}

	getViewType(): string {
		return ANCHOR_LOG_VIEW_TYPE;
	}

	getDisplayText(): string {
		return "Anchor Log";
	}

	getIcon(): string {
		return "anchor";
	}

	async onOpen(): Promise<void> {
		document.addEventListener("visibilitychange", this.visibilityHandler);
		await this.refresh();
	}

	async onClose(): Promise<void> {
		document.removeEventListener("visibilitychange", this.visibilityHandler);
		this.clearToastTimer();
		this.contentEl.empty();
	}

	async openBackfillModal(): Promise<void> {
		const config = this.config ?? (await this.repo.loadConfig());
		this.config = config;
		const day = this.selectedDay || getCurrentLogicalDate(new Date(), config.dayCutoffHour);
		new EventRecordModal(this.app, {
			mode: "create",
			events: config.events,
			initialDay: day,
			onSave: async (_prevDay, saved) => {
				await this.repo.appendEvent(saved);
				new Notice("已补记一条事件");
				await this.refresh();
			},
		}).open();
	}

	async refresh(): Promise<void> {
		const seq = ++this.renderSeq;
		const config = await this.repo.loadConfig();
		if (seq !== this.renderSeq) return;
		this.config = config;

		const today = getCurrentLogicalDate(new Date(), config.dayCutoffHour);
		if (!this.selectedDay || this.followingToday) {
			this.selectedDay = today;
			this.followingToday = true;
		}

		if (!this.selectedEventId || !config.events.some((e) => e.id === this.selectedEventId)) {
			const firstActive = config.events.find((e) => !e.archived) ?? config.events[0];
			this.selectedEventId = firstActive?.id ?? null;
		}
		if (!this.selectedPairId || !config.pairs.some((p) => p.id === this.selectedPairId)) {
			this.selectedPairId = config.pairs[0]?.id ?? null;
		}

		if (this.activeTab === "log") {
			const monthData = await this.repo.loadMonth(getMonthKey(this.selectedDay));
			if (seq !== this.renderSeq) return;
			this.renderShell(config, (body) => this.renderLogTab(body, config, today, monthData));
		} else if (this.activeTab === "stats") {
			const rangeData = await this.loadStatsRangeData(today);
			if (seq !== this.renderSeq) return;
			this.renderShell(config, (body) =>
				this.renderStatsTab(body, config, rangeData.startDay, rangeData.endDay, rangeData.data)
			);
		} else {
			this.renderShell(config, (body) => this.renderConfigTab(body, config));
		}
	}

	private async loadStatsRangeData(
		today: string
	): Promise<{ startDay: string; endDay: string; data: MonthlyLogData }> {
		if (this.statsRange === "all") {
			const data = await this.repo.loadAll();
			if (data.events.length === 0) {
				return {
					startDay: addCalendarDays(today, -13),
					endDay: today,
					data,
				};
			}
			let earliest = data.events[0].day;
			let latest = today;
			for (const ev of data.events) {
				if (ev.day < earliest) earliest = ev.day;
				if (ev.day > latest) latest = ev.day;
			}
			return { startDay: earliest, endDay: latest, data };
		}

		const spanDays = this.statsRange === "7d" ? 7 : this.statsRange === "14d" ? 14 : 30;
		const startDay = addCalendarDays(today, -(spanDays - 1));
		const data = await this.repo.loadRange(startDay, today, true);
		return { startDay, endDay: today, data };
	}

	private renderShell(config: AnchorConfig, renderBody: (bodyEl: HTMLElement) => void): void {
		const { contentEl } = this;
		const scrollTop = contentEl.scrollTop;
		contentEl.empty();
		contentEl.addClass("al-root");

		const header = contentEl.createDiv({ cls: "al-header" });
		const tabs = header.createDiv({ cls: "al-tabs" });

		const tabSpecs: Array<{ key: ViewTab; label: string }> = [
			{ key: "log", label: "打卡" },
			{ key: "stats", label: "统计" },
			{ key: "config", label: "配置" },
		];
		for (const spec of tabSpecs) {
			const btn = tabs.createEl("button", {
				text: spec.label,
				cls: this.activeTab === spec.key ? "al-tab al-tab-active" : "al-tab",
				attr: { type: "button" },
			});
			btn.addEventListener("click", () => {
				if (this.activeTab !== spec.key) {
					this.activeTab = spec.key;
					void this.refresh();
				}
			});
		}

		const refreshBtn = header.createEl("button", {
			cls: "al-icon-btn",
			attr: { type: "button", "aria-label": "刷新数据" },
		});
		setIcon(refreshBtn, "refresh-cw");
		refreshBtn.addEventListener("click", () => {
			void this.refresh();
		});

		const body = contentEl.createDiv({ cls: "al-body" });
		renderBody(body);

		this.toastEl = contentEl.createDiv({ cls: "al-toast-host" });
		this.renderToast(config);

		contentEl.scrollTop = scrollTop;
	}

	private renderLogTab(
		body: HTMLElement,
		config: AnchorConfig,
		today: string,
		monthData: MonthlyLogData
	): void {
		const isToday = this.selectedDay === today;
		const dayEvents = monthData.events.filter((e) => e.day === this.selectedDay);
		const dayNote = monthData.dayNotes.get(this.selectedDay)?.note ?? "";
		const eventsById = new Map(config.events.map((e) => [e.id, e]));

		// Date navigation bar
		const dateBar = body.createDiv({ cls: "al-date-bar" });
		const prevBtn = dateBar.createEl("button", {
			cls: "al-date-nav-btn",
			attr: { type: "button", "aria-label": "前一天" },
		});
		setIcon(prevBtn, "chevron-left");
		prevBtn.addEventListener("click", () => {
			this.selectedDay = addCalendarDays(this.selectedDay, -1);
			this.followingToday = this.selectedDay === today;
			void this.refresh();
		});

		const dateCenter = dateBar.createDiv({ cls: "al-date-center" });
		dateCenter.createSpan({
			text: formatDayWithWeekday(this.selectedDay),
			cls: "al-date-label",
		});
		if (isToday) {
			dateCenter.createSpan({ text: "今天", cls: "al-badge al-badge-accent" });
		} else {
			const backBtn = dateCenter.createEl("button", {
				text: "回今天",
				cls: "al-pill-btn",
				attr: { type: "button" },
			});
			backBtn.addEventListener("click", () => {
				this.selectedDay = today;
				this.followingToday = true;
				void this.refresh();
			});
		}

		const nextBtn = dateBar.createEl("button", {
			cls: "al-date-nav-btn",
			attr: { type: "button", "aria-label": "后一天" },
		});
		setIcon(nextBtn, "chevron-right");
		nextBtn.addEventListener("click", () => {
			this.selectedDay = addCalendarDays(this.selectedDay, 1);
			this.followingToday = this.selectedDay === today;
			void this.refresh();
		});

		if (!isToday) {
			body.createDiv({
				cls: "al-past-hint",
				text: "当前正在查看历史逻辑日，点击下方按钮将打开补记弹窗",
			});
		}

		// Fixed-position check-in button grid
		const activeEvents = config.events.filter((e) => !e.archived);
		const grid = body.createDiv({ cls: "al-action-grid" });

		for (const ev of activeEvents) {
			const matches = dayEvents.filter((r) => r.event === ev.id);
			const recorded = matches.length > 0;
			const latest = recorded ? matches[matches.length - 1] : null;

			const btn = grid.createEl("button", {
				cls: recorded && !ev.multi ? "al-action-btn al-action-btn-done" : "al-action-btn",
				attr: { type: "button" },
			});

			const topRow = btn.createDiv({ cls: "al-action-top" });
			const dot = topRow.createSpan({ cls: "al-dot-swatch" });
			dot.style.backgroundColor = ev.color;
			topRow.createSpan({ text: ev.label, cls: "al-action-label" });

			const subRow = btn.createDiv({ cls: "al-action-sub" });
			if (latest) {
				const rel = wallClockHoursRelativeToDay(latest.ts, this.selectedDay);
				const timeStr =
					rel !== null && rel >= 24
						? formatRelativeHours(rel, "compact")
						: formatWallClockHHMM(latest.ts);
				if (matches.length > 1 || ev.multi) {
					subRow.setText(`×${matches.length} · ${timeStr}`);
				} else {
					subRow.setText(timeStr);
				}
			} else {
				subRow.setText("点击记录");
				subRow.addClass("al-action-sub-empty");
			}

			btn.addEventListener("click", () => {
				void this.handleEventTap(ev, config, isToday);
			});
		}

		// Optional day note strip
		const noteWrap = body.createDiv({ cls: "al-day-note-wrap" });
		const noteInput = noteWrap.createEl("input", {
			cls: "al-day-note-input",
		});
		noteInput.type = "text";
		noteInput.placeholder = "当日简记（可选，留空即可）...";
		noteInput.value = dayNote;
		let savedNote = dayNote;
		const commitNote = async (): Promise<void> => {
			const nextVal = noteInput.value.trim();
			if (nextVal === savedNote.trim()) return;
			savedNote = nextVal;
			await this.repo.upsertDayNote(this.selectedDay, nextVal);
		};
		noteInput.addEventListener("blur", () => {
			void commitNote();
		});
		noteInput.addEventListener("keydown", (evt) => {
			if (evt.key === "Enter") {
				evt.preventDefault();
				noteInput.blur();
			}
		});

		// Day's recorded timeline list
		const listSection = body.createDiv({ cls: "al-section" });
		const listHeader = listSection.createDiv({ cls: "al-section-header" });
		listHeader.createSpan({
			text: `当日记录（${dayEvents.length}）`,
			cls: "al-section-title",
		});

		const backfillBtn = listHeader.createEl("button", {
			text: "+ 补记",
			cls: "al-pill-btn",
			attr: { type: "button" },
		});
		backfillBtn.addEventListener("click", () => {
			new EventRecordModal(this.app, {
				mode: "create",
				events: config.events,
				initialDay: this.selectedDay,
				onSave: async (_prevDay, saved) => {
					await this.repo.appendEvent(saved);
					new Notice("已补记一条事件");
					await this.refresh();
				},
			}).open();
		});

		if (dayEvents.length === 0) {
			listSection.createDiv({
				cls: "al-empty-list",
				text: "当天暂无记录，点上方按钮即可一键打点。",
			});
			return;
		}

		const list = listSection.createDiv({ cls: "al-log-list" });
		for (const rec of dayEvents) {
			const def = eventsById.get(rec.event);
			const row = list.createDiv({ cls: "al-log-row" });

			const dot = row.createSpan({ cls: "al-dot-swatch" });
			dot.style.backgroundColor = def?.color ?? "var(--interactive-accent)";

			const rel = wallClockHoursRelativeToDay(rec.ts, rec.day);
			const timeText =
				rel !== null && rel >= 24
					? formatRelativeHours(rel, "verbose")
					: formatWallClockHHMM(rec.ts);
			row.createSpan({ text: timeText, cls: "al-log-time" });

			const mainCol = row.createDiv({ cls: "al-log-main" });
			const nameLine = mainCol.createDiv({ cls: "al-log-name-line" });
			nameLine.createSpan({ text: def?.label ?? rec.event, cls: "al-log-name" });
			if (rec.backfilled) {
				nameLine.createSpan({ text: "补记", cls: "al-badge" });
			}
			if (rec.note) {
				mainCol.createDiv({ text: rec.note, cls: "al-log-note" });
			}

			const editIcon = row.createSpan({ cls: "al-log-chevron" });
			setIcon(editIcon, "pencil");

			row.addEventListener("click", () => {
				this.openEditRecordModal(config, rec);
			});
		}
	}

	private async handleEventTap(
		ev: EventDefinition,
		config: AnchorConfig,
		isToday: boolean
	): Promise<void> {
		if (!isToday) {
			new EventRecordModal(this.app, {
				mode: "create",
				events: config.events,
				initialDay: this.selectedDay,
				initialEventId: ev.id,
				onSave: async (_prevDay, saved) => {
					await this.repo.appendEvent(saved);
					new Notice(`已补记 ${ev.label}`);
					await this.refresh();
				},
			}).open();
			return;
		}

		// Short debounce against accidental double-taps on touchscreens
		const nowMs = Date.now();
		const lastTap = this.lastTapByEvent.get(ev.id) ?? 0;
		if (nowMs - lastTap < 800) {
			return;
		}
		this.lastTapByEvent.set(ev.id, nowMs);

		const now = new Date();
		const ts = formatLocalIso(now);
		const record: EventRecord = {
			id: generateRecordId("evt"),
			kind: "event",
			ts,
			tz: getSystemTimeZone(),
			day: this.selectedDay,
			event: ev.id,
			note: "",
			backfilled: false,
		};

		await this.repo.appendEvent(record);
		this.showToast({ record, label: ev.label });
		await this.refresh();
	}

	private openEditRecordModal(config: AnchorConfig, rec: EventRecord): void {
		new EventRecordModal(this.app, {
			mode: "edit",
			events: config.events,
			initialDay: rec.day,
			record: rec,
			onSave: async (prevDay, saved) => {
				if (prevDay) {
					await this.repo.updateEvent(prevDay, saved);
				} else {
					await this.repo.appendEvent(saved);
				}
				if (this.toast?.record.id === saved.id) {
					this.toast = null;
					this.clearToastTimer();
				}
				await this.refresh();
			},
			onDelete: async (target) => {
				await this.repo.deleteEvent(target.day, target.id);
				if (this.toast?.record.id === target.id) {
					this.toast = null;
					this.clearToastTimer();
				}
				new Notice("已删除记录");
				await this.refresh();
			},
		}).open();
	}

	private clearToastTimer(): void {
		if (this.toastTimer !== null) {
			window.clearTimeout(this.toastTimer);
			this.toastTimer = null;
		}
	}

	private showToast(state: ToastState): void {
		this.toast = state;
		this.clearToastTimer();
		this.toastTimer = window.setTimeout(() => {
			this.toast = null;
			this.toastTimer = null;
			if (this.config) this.renderToast(this.config);
		}, 9000);
	}

	private renderToast(config: AnchorConfig): void {
		if (!this.toastEl) return;
		this.toastEl.empty();
		if (!this.toast) return;

		const { record, label } = this.toast;
		const bar = this.toastEl.createDiv({ cls: "al-toast" });

		const info = bar.createDiv({ cls: "al-toast-info" });
		info.setText(`已记录 ${label} ${formatWallClockHHMM(record.ts)}`);

		const actions = bar.createDiv({ cls: "al-toast-actions" });

		const shiftMinutes = (delta: number): void => {
			const shiftedTs = shiftTimestampMinutes(record.ts, delta);
			const updated: EventRecord = {
				...record,
				ts: shiftedTs,
				backfilled: true,
			};
			this.showToast({ record: updated, label });
			void this.repo.updateEvent(record.day, updated).then(() => this.refresh());
		};

		const btn5 = actions.createEl("button", {
			text: "-5分",
			cls: "al-toast-btn",
			attr: { type: "button" },
		});
		btn5.addEventListener("click", () => shiftMinutes(-5));

		const btn15 = actions.createEl("button", {
			text: "-15分",
			cls: "al-toast-btn",
			attr: { type: "button" },
		});
		btn15.addEventListener("click", () => shiftMinutes(-15));

		const btnEdit = actions.createEl("button", {
			text: "备注/改时",
			cls: "al-toast-btn",
			attr: { type: "button" },
		});
		btnEdit.addEventListener("click", () => {
			this.openEditRecordModal(config, record);
		});

		const btnUndo = actions.createEl("button", {
			text: "撤销",
			cls: "al-toast-btn al-toast-btn-danger",
			attr: { type: "button" },
		});
		btnUndo.addEventListener("click", () => {
			this.toast = null;
			this.clearToastTimer();
			void this.repo.deleteEvent(record.day, record.id).then(() => {
				new Notice(`已撤销 ${label}`);
				return this.refresh();
			});
		});
	}

	private renderStatsTab(
		body: HTMLElement,
		config: AnchorConfig,
		startDay: string,
		endDay: string,
		data: MonthlyLogData
	): void {
		const eventsById = new Map(config.events.map((e) => [e.id, e]));

		// Range switcher
		const rangeBar = body.createDiv({ cls: "al-range-bar" });
		const ranges: Array<{ key: StatsRangeKey; label: string }> = [
			{ key: "7d", label: "7天" },
			{ key: "14d", label: "14天" },
			{ key: "30d", label: "30天" },
			{ key: "all", label: "全部" },
		];
		for (const r of ranges) {
			const btn = rangeBar.createEl("button", {
				text: r.label,
				cls: this.statsRange === r.key ? "al-pill-btn al-pill-btn-active" : "al-pill-btn",
				attr: { type: "button" },
			});
			btn.addEventListener("click", () => {
				if (this.statsRange !== r.key) {
					this.statsRange = r.key;
					this.inspectedEventPoint = null;
					this.inspectedDurationDay = null;
					this.inspectedTimelinePoint = null;
					void this.refresh();
				}
			});
		}
		rangeBar.createSpan({
			text: `${startDay} ~ ${endDay}`,
			cls: "al-range-caption",
		});

		// Card 1: Single-event time trend
		this.renderEventTrendCard(body, config, eventsById, startDay, endDay, data);

		// Card 2: Paired duration trend
		if (config.pairs.length > 0) {
			this.renderDurationCard(body, config, eventsById, startDay, endDay, data);
		}

		// Card 3: Daily multi-event swimlane timeline
		this.renderTimelineCard(body, config, eventsById, startDay, endDay, data);
	}

	private renderEventTrendCard(
		body: HTMLElement,
		config: AnchorConfig,
		eventsById: Map<string, EventDefinition>,
		startDay: string,
		endDay: string,
		data: MonthlyLogData
	): void {
		const card = body.createDiv({ cls: "al-card" });
		const head = card.createDiv({ cls: "al-card-header" });
		head.createSpan({ text: "事件时间趋势", cls: "al-card-title" });

		const controls = card.createDiv({ cls: "al-controls-row" });
		const select = controls.createEl("select", { cls: "al-select dropdown" });
		for (const ev of config.events) {
			const opt = select.createEl("option", {
				value: ev.id,
				text: ev.archived ? `${ev.label}（已归档）` : ev.label,
			});
			if (ev.id === this.selectedEventId) opt.selected = true;
		}
		select.addEventListener("change", () => {
			this.selectedEventId = select.value;
			this.inspectedEventPoint = null;
			void this.refresh();
		});

		const modeGroup = controls.createDiv({ cls: "al-segmented-mini" });
		const modes: Array<{ key: TrendAggregationMode; label: string }> = [
			{ key: "last", label: "末次" },
			{ key: "first", label: "首次" },
			{ key: "all", label: "全部" },
		];
		for (const m of modes) {
			const btn = modeGroup.createEl("button", {
				text: m.label,
				cls: this.eventTrendMode === m.key ? "al-mini-btn al-mini-btn-active" : "al-mini-btn",
				attr: { type: "button" },
			});
			btn.addEventListener("click", () => {
				if (this.eventTrendMode !== m.key) {
					this.eventTrendMode = m.key;
					this.inspectedEventPoint = null;
					void this.refresh();
				}
			});
		}

		if (!this.selectedEventId) return;
		const eventDef = eventsById.get(this.selectedEventId);
		const trend = computeEventTrend(
			data.events,
			startDay,
			endDay,
			this.selectedEventId,
			this.eventTrendMode
		);

		const statsRow = card.createDiv({ cls: "al-stats-strip" });
		this.addStatChip(statsRow, "记录天数", `${trend.stats.recordedDays}/${trend.stats.totalDays}`);
		this.addStatChip(
			statsRow,
			"均值",
			trend.stats.meanHours !== null
				? formatRelativeHours(trend.stats.meanHours, "verbose")
				: "--"
		);
		this.addStatChip(
			statsRow,
			"中位",
			trend.stats.medianHours !== null
				? formatRelativeHours(trend.stats.medianHours, "verbose")
				: "--"
		);
		this.addStatChip(
			statsRow,
			"范围",
			trend.stats.minHours !== null && trend.stats.maxHours !== null
				? `${formatRelativeHours(trend.stats.minHours, "compact")} ~ ${formatRelativeHours(trend.stats.maxHours, "compact")}`
				: "--"
		);

		const chartHost = card.createDiv({ cls: "al-chart-host" });
		const detailHost = card.createDiv({ cls: "al-detail-host" });

		const renderDetail = (): void => {
			detailHost.empty();
			const pt = this.inspectedEventPoint;
			if (!pt) return;
			this.renderEventPointDetail(detailHost, config, eventsById, pt, data.dayNotes.get(pt.day)?.note);
		};

		const drawChart = (): void => {
			renderEventTrendChart(
				chartHost,
				trend,
				eventDef,
				this.inspectedEventPoint?.record.id ?? null,
				(pt) => {
					this.inspectedEventPoint = pt;
					drawChart();
					renderDetail();
				}
			);
		};
		drawChart();
		renderDetail();
	}

	private renderDurationCard(
		body: HTMLElement,
		config: AnchorConfig,
		eventsById: Map<string, EventDefinition>,
		startDay: string,
		endDay: string,
		data: MonthlyLogData
	): void {
		const card = body.createDiv({ cls: "al-card" });
		const head = card.createDiv({ cls: "al-card-header" });
		head.createSpan({ text: "配对耗时趋势", cls: "al-card-title" });

		const controls = card.createDiv({ cls: "al-controls-row" });
		const select = controls.createEl("select", { cls: "al-select dropdown" });
		for (const p of config.pairs) {
			const opt = select.createEl("option", { value: p.id, text: p.label });
			if (p.id === this.selectedPairId) opt.selected = true;
		}
		select.addEventListener("change", () => {
			this.selectedPairId = select.value;
			this.inspectedDurationDay = null;
			void this.refresh();
		});

		const pair = config.pairs.find((p) => p.id === this.selectedPairId) ?? config.pairs[0];
		if (!pair) return;

		const startLabel = eventsById.get(pair.startEventId)?.label ?? pair.startEventId;
		const endLabel = eventsById.get(pair.endEventId)?.label ?? pair.endEventId;
		controls.createSpan({
			text: `${startLabel} → ${endLabel}${pair.crossDay ? "（跨日）" : ""}`,
			cls: "al-pair-sub",
		});

		const trend = computePairDurationTrend(data.events, startDay, endDay, pair);

		const statsRow = card.createDiv({ cls: "al-stats-strip" });
		this.addStatChip(statsRow, "有效天数", `${trend.stats.validDays}/${trend.stats.totalDays}`);
		this.addStatChip(
			statsRow,
			"均值",
			trend.stats.meanMinutes !== null ? formatDurationMinutes(trend.stats.meanMinutes) : "--"
		);
		this.addStatChip(
			statsRow,
			"中位",
			trend.stats.medianMinutes !== null
				? formatDurationMinutes(trend.stats.medianMinutes)
				: "--"
		);
		this.addStatChip(
			statsRow,
			"范围",
			trend.stats.minMinutes !== null && trend.stats.maxMinutes !== null
				? `${formatDurationMinutes(trend.stats.minMinutes)} ~ ${formatDurationMinutes(trend.stats.maxMinutes)}`
				: "--"
		);

		const chartHost = card.createDiv({ cls: "al-chart-host" });
		const detailHost = card.createDiv({ cls: "al-detail-host" });

		const renderDetail = (): void => {
			detailHost.empty();
			const day = this.inspectedDurationDay;
			if (!day || day.durationMinutes === null) return;
			const box = detailHost.createDiv({ cls: "al-detail-box" });
			const top = box.createDiv({ cls: "al-detail-top" });
			top.createSpan({
				text: `${formatDayWithWeekday(day.day)} · ${pair.label} ${formatDurationMinutes(day.durationMinutes)}`,
				cls: "al-detail-title",
			});
			for (const seg of day.segments) {
				const line = box.createDiv({ cls: "al-detail-sub" });
				line.setText(
					`${formatWallClockHHMM(seg.start.ts)} (${seg.start.day}) → ${formatWallClockHHMM(seg.end.ts)} (${seg.end.day}) · ${formatDurationMinutes(seg.durationMinutes)}`
				);
			}
		};

		const drawChart = (): void => {
			renderDurationTrendChart(
				chartHost,
				trend,
				this.inspectedDurationDay?.day ?? null,
				(d) => {
					this.inspectedDurationDay = d;
					drawChart();
					renderDetail();
				}
			);
		};
		drawChart();
		renderDetail();
	}

	private renderTimelineCard(
		body: HTMLElement,
		config: AnchorConfig,
		eventsById: Map<string, EventDefinition>,
		startDay: string,
		endDay: string,
		data: MonthlyLogData
	): void {
		const card = body.createDiv({ cls: "al-card" });
		const head = card.createDiv({ cls: "al-card-header" });
		head.createSpan({ text: "日内全事件时间轴", cls: "al-card-title" });

		const legend = card.createDiv({ cls: "al-legend" });
		const visibleIds = new Set<string>();
		for (const ev of config.events) {
			if (ev.archived && !data.events.some((r) => r.event === ev.id)) continue;
			const hidden = this.hiddenTimelineEvents.has(ev.id);
			if (!hidden) visibleIds.add(ev.id);

			const chip = legend.createEl("button", {
				cls: hidden ? "al-legend-chip al-legend-chip-off" : "al-legend-chip",
				attr: { type: "button" },
			});
			const dot = chip.createSpan({ cls: "al-dot-swatch" });
			dot.style.backgroundColor = ev.color;
			chip.createSpan({ text: ev.label });
			chip.addEventListener("click", () => {
				if (this.hiddenTimelineEvents.has(ev.id)) {
					this.hiddenTimelineEvents.delete(ev.id);
				} else {
					this.hiddenTimelineEvents.add(ev.id);
				}
				void this.refresh();
			});
		}

		const timeline = computeDailyTimeline(data.events, startDay, endDay, visibleIds);
		const chartHost = card.createDiv({ cls: "al-chart-host al-timeline-scroll" });
		const detailHost = card.createDiv({ cls: "al-detail-host" });

		const renderDetail = (): void => {
			detailHost.empty();
			const pt = this.inspectedTimelinePoint;
			if (!pt) return;
			this.renderEventPointDetail(detailHost, config, eventsById, pt, data.dayNotes.get(pt.day)?.note);
		};

		const drawChart = (): void => {
			renderDailyTimelineChart(
				chartHost,
				timeline,
				eventsById,
				this.inspectedTimelinePoint?.record.id ?? null,
				(pt) => {
					this.inspectedTimelinePoint = pt;
					drawChart();
					renderDetail();
				}
			);
		};
		drawChart();
		renderDetail();
	}

	private renderEventPointDetail(
		host: HTMLElement,
		config: AnchorConfig,
		eventsById: Map<string, EventDefinition>,
		pt: EventTrendPoint,
		dayNote: string | undefined
	): void {
		const def = eventsById.get(pt.record.event);
		const box = host.createDiv({ cls: "al-detail-box" });
		const top = box.createDiv({ cls: "al-detail-top" });

		const titleGroup = top.createDiv({ cls: "al-detail-title-group" });
		const dot = titleGroup.createSpan({ cls: "al-dot-swatch" });
		dot.style.backgroundColor = def?.color ?? "var(--interactive-accent)";
		titleGroup.createSpan({
			text: `${formatDayWithWeekday(pt.day)} · ${def?.label ?? pt.record.event} ${formatRelativeHours(pt.relativeHours, "verbose")}`,
			cls: "al-detail-title",
		});
		if (pt.record.backfilled) {
			titleGroup.createSpan({ text: "补记", cls: "al-badge" });
		}

		const editBtn = top.createEl("button", {
			text: "编辑",
			cls: "al-pill-btn",
			attr: { type: "button" },
		});
		editBtn.addEventListener("click", () => {
			this.openEditRecordModal(config, pt.record);
		});

		box.createDiv({
			cls: "al-detail-sub",
			text: `原始时间：${pt.record.ts}（${pt.record.tz}）`,
		});
		if (pt.record.note) {
			box.createDiv({
				cls: "al-detail-note",
				text: `事件备注：${pt.record.note}`,
			});
		}
		if (dayNote) {
			box.createDiv({
				cls: "al-detail-note",
				text: `当日简记：${dayNote}`,
			});
		}
	}

	private addStatChip(row: HTMLElement, label: string, value: string): void {
		const chip = row.createDiv({ cls: "al-stat-chip" });
		chip.createDiv({ text: label, cls: "al-stat-label" });
		chip.createDiv({ text: value, cls: "al-stat-value" });
	}

	private renderConfigTab(body: HTMLElement, config: AnchorConfig): void {
		// General day cutoff setting
		const generalCard = body.createDiv({ cls: "al-card" });
		const genHeader = generalCard.createDiv({ cls: "al-card-header" });
		genHeader.createSpan({ text: "基本规则", cls: "al-card-title" });

		const cutoffRow = generalCard.createDiv({ cls: "al-config-row" });
		const cutoffLeft = cutoffRow.createDiv({ cls: "al-config-text" });
		cutoffLeft.createDiv({ text: "逻辑日换日时间", cls: "al-config-name" });
		cutoffLeft.createDiv({
			text: "此时间之前的凌晨打卡默认归入前一天（如 00:35 上床归入前一日）",
			cls: "al-config-desc",
		});
		const cutoffSelect = cutoffRow.createEl("select", { cls: "al-select dropdown" });
		for (let h = 0; h <= 8; h++) {
			const opt = cutoffSelect.createEl("option", {
				value: String(h),
				text: `${String(h).padStart(2, "0")}:00`,
			});
			if (h === config.dayCutoffHour) opt.selected = true;
		}
		cutoffSelect.addEventListener("change", () => {
			const nextHour = Number(cutoffSelect.value);
			const nextCfg: AnchorConfig = { ...config, dayCutoffHour: nextHour };
			void this.repo.saveConfig(nextCfg).then(() => {
				new Notice(`换日时间已设为 ${String(nextHour).padStart(2, "0")}:00`);
				return this.refresh();
			});
		});

		// Events management card
		const eventsCard = body.createDiv({ cls: "al-card" });
		const evHeader = eventsCard.createDiv({ cls: "al-card-header" });
		evHeader.createSpan({ text: "关键行为事件定义", cls: "al-card-title" });
		const addEvBtn = evHeader.createEl("button", {
			text: "+ 新增事件",
			cls: "al-pill-btn al-pill-btn-active",
			attr: { type: "button" },
		});
		addEvBtn.addEventListener("click", () => {
			new EventDefinitionModal(this.app, {
				mode: "create",
				existingIds: new Set(config.events.map((e) => e.id)),
				initialOrder: config.events.length,
				onSave: async (def) => {
					const nextCfg: AnchorConfig = {
						...config,
						events: [...config.events, def],
					};
					await this.repo.saveConfig(nextCfg);
					new Notice(`已新增事件「${def.label}」`);
					await this.refresh();
				},
			}).open();
		});

		const activeEvents = config.events.filter((e) => !e.archived);
		const archivedEvents = config.events.filter((e) => e.archived);

		for (let idx = 0; idx < activeEvents.length; idx++) {
			const ev = activeEvents[idx];
			const row = eventsCard.createDiv({ cls: "al-config-row" });

			const left = row.createDiv({ cls: "al-config-text" });
			const titleLine = left.createDiv({ cls: "al-config-name-line" });
			const dot = titleLine.createSpan({ cls: "al-dot-swatch" });
			dot.style.backgroundColor = ev.color;
			titleLine.createSpan({ text: ev.label, cls: "al-config-name" });
			titleLine.createSpan({ text: ev.id, cls: "al-code-pill" });
			if (ev.multi) {
				titleLine.createSpan({ text: "多次/日", cls: "al-badge" });
			}
			if (ev.description) {
				left.createDiv({ text: ev.description, cls: "al-config-desc" });
			}

			const btns = row.createDiv({ cls: "al-config-actions" });
			const move = (dir: -1 | 1): void => {
				const targetIdx = idx + dir;
				if (targetIdx < 0 || targetIdx >= activeEvents.length) return;
				const reordered = [...activeEvents];
				const [item] = reordered.splice(idx, 1);
				reordered.splice(targetIdx, 0, item);
				const merged = [...reordered, ...archivedEvents].map((itemDef, i) => ({
					...itemDef,
					order: i,
				}));
				void this.repo.saveConfig({ ...config, events: merged }).then(() => this.refresh());
			};

			const upBtn = btns.createEl("button", {
				cls: "al-mini-icon-btn",
				attr: { type: "button", "aria-label": "上移" },
			});
			setIcon(upBtn, "arrow-up");
			upBtn.disabled = idx === 0;
			upBtn.addEventListener("click", () => move(-1));

			const downBtn = btns.createEl("button", {
				cls: "al-mini-icon-btn",
				attr: { type: "button", "aria-label": "下移" },
			});
			setIcon(downBtn, "arrow-down");
			downBtn.disabled = idx === activeEvents.length - 1;
			downBtn.addEventListener("click", () => move(1));

			const editBtn = btns.createEl("button", {
				cls: "al-mini-icon-btn",
				attr: { type: "button", "aria-label": "编辑" },
			});
			setIcon(editBtn, "pencil");
			editBtn.addEventListener("click", () => {
				new EventDefinitionModal(this.app, {
					mode: "edit",
					existingIds: new Set(config.events.map((e) => e.id)),
					initialOrder: ev.order,
					definition: ev,
					onSave: async (updated) => {
						const nextEvents = config.events.map((e) =>
							e.id === updated.id ? updated : e
						);
						await this.repo.saveConfig({ ...config, events: nextEvents });
						await this.refresh();
					},
				}).open();
			});

			const archiveBtn = btns.createEl("button", {
				cls: "al-mini-icon-btn",
				attr: { type: "button", "aria-label": "归档" },
			});
			setIcon(archiveBtn, "archive");
			archiveBtn.addEventListener("click", () => {
				if (activeEvents.length <= 1) {
					new Notice("至少保留一个活跃事件");
					return;
				}
				const nextEvents = config.events.map((e) =>
					e.id === ev.id ? { ...e, archived: true } : e
				);
				void this.repo.saveConfig({ ...config, events: nextEvents }).then(() => {
					new Notice(`已归档「${ev.label}」，历史数据已保留`);
					return this.refresh();
				});
			});
		}

		if (archivedEvents.length > 0) {
			const archivedSection = eventsCard.createDiv({ cls: "al-archived-section" });
			archivedSection.createDiv({ text: "已归档事件", cls: "al-archived-title" });
			for (const ev of archivedEvents) {
				const row = archivedSection.createDiv({ cls: "al-config-row" });
				const left = row.createDiv({ cls: "al-config-text" });
				const line = left.createDiv({ cls: "al-config-name-line" });
				line.createSpan({ text: ev.label, cls: "al-config-name" });
				line.createSpan({ text: ev.id, cls: "al-code-pill" });
				const restoreBtn = row.createEl("button", {
					text: "恢复",
					cls: "al-pill-btn",
					attr: { type: "button" },
				});
				restoreBtn.addEventListener("click", () => {
					const nextEvents = config.events.map((e) =>
						e.id === ev.id ? { ...e, archived: false } : e
					);
					void this.repo.saveConfig({ ...config, events: nextEvents }).then(() => {
						new Notice(`已恢复「${ev.label}」`);
						return this.refresh();
					});
				});
			}
		}

		// Duration pairs card
		const pairsCard = body.createDiv({ cls: "al-card" });
		const pairHeader = pairsCard.createDiv({ cls: "al-card-header" });
		pairHeader.createSpan({ text: "配对耗时指标", cls: "al-card-title" });
		const addPairBtn = pairHeader.createEl("button", {
			text: "+ 新增配对",
			cls: "al-pill-btn al-pill-btn-active",
			attr: { type: "button" },
		});
		addPairBtn.addEventListener("click", () => {
			new DurationPairModal(this.app, {
				mode: "create",
				events: config.events,
				existingPairIds: new Set(config.pairs.map((p) => p.id)),
				onSave: async (pair) => {
					const nextCfg: AnchorConfig = {
						...config,
						pairs: [...config.pairs, pair],
					};
					await this.repo.saveConfig(nextCfg);
					new Notice(`已新增配对耗时「${pair.label}」`);
					await this.refresh();
				},
			}).open();
		});

		const eventsById = new Map(config.events.map((e) => [e.id, e]));
		if (config.pairs.length === 0) {
			pairsCard.createDiv({ cls: "al-empty-list", text: "暂无配对耗时指标" });
		} else {
			for (const pair of config.pairs) {
				this.renderPairConfigRow(pairsCard, config, pair, eventsById);
			}
		}

		// Footer note about synced file location
		body.createDiv({
			cls: "al-config-footer",
			text: `配置文件：${this.repo.getConfigPath()}（随官方 Obsidian Sync 自动跨端同步，并供 AI Agent 直接读取）`,
		});
	}

	private renderPairConfigRow(
		container: HTMLElement,
		config: AnchorConfig,
		pair: DurationPair,
		eventsById: Map<string, EventDefinition>
	): void {
		const row = container.createDiv({ cls: "al-config-row" });
		const left = row.createDiv({ cls: "al-config-text" });
		const titleLine = left.createDiv({ cls: "al-config-name-line" });
		titleLine.createSpan({ text: pair.label, cls: "al-config-name" });
		if (pair.crossDay) {
			titleLine.createSpan({ text: "跨日", cls: "al-badge" });
		}
		const startLabel = eventsById.get(pair.startEventId)?.label ?? pair.startEventId;
		const endLabel = eventsById.get(pair.endEventId)?.label ?? pair.endEventId;
		left.createDiv({
			text: `${startLabel} → ${endLabel}${pair.description ? ` · ${pair.description}` : ""}`,
			cls: "al-config-desc",
		});

		const btns = row.createDiv({ cls: "al-config-actions" });
		const editBtn = btns.createEl("button", {
			cls: "al-mini-icon-btn",
			attr: { type: "button", "aria-label": "编辑配对" },
		});
		setIcon(editBtn, "pencil");
		editBtn.addEventListener("click", () => {
			new DurationPairModal(this.app, {
				mode: "edit",
				events: config.events,
				existingPairIds: new Set(config.pairs.map((p) => p.id)),
				pair,
				onSave: async (updated) => {
					const nextPairs = config.pairs.map((p) =>
						p.id === updated.id ? updated : p
					);
					await this.repo.saveConfig({ ...config, pairs: nextPairs });
					await this.refresh();
				},
			}).open();
		});

		const delBtn = btns.createEl("button", {
			cls: "al-mini-icon-btn",
			attr: { type: "button", "aria-label": "删除配对" },
		});
		setIcon(delBtn, "trash-2");
		delBtn.addEventListener("click", () => {
			const nextPairs = config.pairs.filter((p) => p.id !== pair.id);
			void this.repo.saveConfig({ ...config, pairs: nextPairs }).then(() => {
				new Notice(`已删除配对「${pair.label}」`);
				return this.refresh();
			});
		});
	}
}
