import { Modal, Notice, Setting } from "obsidian";
import type { App } from "obsidian";
import { EVENT_COLOR_PALETTE } from "./types.ts";
import type { DurationPair, EventDefinition, EventRecord } from "./types.ts";
import { generateRecordId, slugifyEventId } from "./storage.ts";
import {
	addCalendarDays,
	buildTimestampFromLocalParts,
	formatLocalIso,
	getDeviceOffsetString,
	getSystemTimeZone,
	isValidCalendarDate,
	pad2,
	parseLocalWallClock,
} from "./time.ts";

export interface EventRecordModalOptions {
	mode: "create" | "edit";
	events: EventDefinition[];
	initialDay: string;
	initialEventId?: string;
	record?: EventRecord;
	onSave: (previousDay: string | null, saved: EventRecord) => Promise<void>;
	onDelete?: (record: EventRecord) => Promise<void>;
}

export class EventRecordModal extends Modal {
	private opts: EventRecordModalOptions;

	constructor(app: App, opts: EventRecordModalOptions) {
		super(app);
		this.opts = opts;
	}

	onOpen(): void {
		const { contentEl, titleEl } = this;
		contentEl.empty();
		titleEl.setText(this.opts.mode === "edit" ? "编辑打卡记录" : "补记一条事件");

		const existing = this.opts.record;
		const parsedExisting = existing ? parseLocalWallClock(existing.ts) : null;
		const now = new Date();

		const availableEvents = this.opts.events.filter(
			(e) => !e.archived || (existing && e.id === existing.event)
		);
		let eventId =
			existing?.event ??
			this.opts.initialEventId ??
			availableEvents[0]?.id ??
			"";
		let calendarDate = parsedExisting?.calendarDate ?? this.opts.initialDay;
		let timeHHMM = parsedExisting
			? `${pad2(parsedExisting.hour)}:${pad2(parsedExisting.minute)}`
			: `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
		let logicalDay = existing?.day ?? this.opts.initialDay;
		let note = existing?.note ?? "";
		let backfilled = existing ? existing.backfilled : true;
		const preservedOffset = parsedExisting?.offsetStr ?? getDeviceOffsetString(now);
		const preservedTz = existing?.tz ?? getSystemTimeZone();
		const preservedSeconds = parsedExisting?.second ?? 0;

		new Setting(contentEl).setName("事件").addDropdown((dd) => {
			for (const ev of availableEvents) {
				dd.addOption(ev.id, ev.archived ? `${ev.label}（已归档）` : ev.label);
			}
			dd.setValue(eventId);
			dd.onChange((val) => {
				eventId = val;
			});
		});

		new Setting(contentEl)
			.setName("真实发生日期")
			.setDesc("跨午夜（例如次日凌晨 00:30）请填真实自然日，再通过下方「归属逻辑日」归到前一天")
			.addText((text) => {
				text.inputEl.type = "date";
				text.setValue(calendarDate);
				text.onChange((val) => {
					calendarDate = val.trim();
				});
			});

		new Setting(contentEl).setName("发生时间").addText((text) => {
			text.inputEl.type = "time";
			text.setValue(timeHHMM);
			text.onChange((val) => {
				timeHHMM = val.trim();
			});
		});

		const refs: { logicalDayInput: HTMLInputElement | null } = { logicalDayInput: null };
		new Setting(contentEl)
			.setName("归属逻辑日")
			.setDesc("决定这条记录归入哪一天的列表和统计曲线")
			.addText((text) => {
				text.inputEl.type = "date";
				text.setValue(logicalDay);
				refs.logicalDayInput = text.inputEl;
				text.onChange((val) => {
					logicalDay = val.trim();
				});
			})
			.addButton((btn) =>
				btn.setButtonText("-1天").onClick(() => {
					if (isValidCalendarDate(logicalDay)) {
						logicalDay = addCalendarDays(logicalDay, -1);
						if (refs.logicalDayInput) refs.logicalDayInput.value = logicalDay;
					}
				})
			)
			.addButton((btn) =>
				btn.setButtonText("+1天").onClick(() => {
					if (isValidCalendarDate(logicalDay)) {
						logicalDay = addCalendarDays(logicalDay, 1);
						if (refs.logicalDayInput) refs.logicalDayInput.value = logicalDay;
					}
				})
			);

		new Setting(contentEl)
			.setName("事件备注（可选）")
			.setDesc("简短记录单点原因，如“早醒赖床”“提前洗澡”")
			.addTextArea((ta) => {
				ta.setPlaceholder("可选，留空即可");
				ta.setValue(note);
				ta.inputEl.rows = 2;
				ta.onChange((val) => {
					note = val;
				});
			});

		new Setting(contentEl)
			.setName("标记为补记")
			.setDesc("用于提示事后估算或手动修改过时间")
			.addToggle((toggle) => {
				toggle.setValue(backfilled);
				toggle.onChange((val) => {
					backfilled = val;
				});
			});

		const actions = new Setting(contentEl);
		if (this.opts.mode === "edit" && existing && this.opts.onDelete) {
			const deleteFn = this.opts.onDelete;
			actions.addButton((btn) =>
				btn
					.setButtonText("删除")
					.setWarning()
					.onClick(() => {
						void deleteFn(existing).then(() => this.close());
					})
			);
		}
		actions.addButton((btn) =>
			btn.setButtonText("取消").onClick(() => this.close())
		);
		actions.addButton((btn) =>
			btn
				.setButtonText("保存")
				.setCta()
				.onClick(() => {
					if (!eventId) {
						new Notice("请选择一个事件");
						return;
					}
					if (!isValidCalendarDate(calendarDate) || !isValidCalendarDate(logicalDay)) {
						new Notice("请填写有效的日期（YYYY-MM-DD）");
						return;
					}
					let ts: string;
					try {
						ts = buildTimestampFromLocalParts(
							calendarDate,
							timeHHMM,
							preservedOffset,
							preservedSeconds
						);
					} catch {
						new Notice("请填写有效的时间（HH:mm）");
						return;
					}

					const saved: EventRecord = {
						id: existing?.id ?? generateRecordId("evt"),
						kind: "event",
						ts,
						tz: preservedTz,
						day: logicalDay,
						event: eventId,
						note: note.trim(),
						backfilled,
						updated: formatLocalIso(),
					};
					void this.opts
						.onSave(existing ? existing.day : null, saved)
						.then(() => this.close());
				})
		);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

export interface EventDefinitionModalOptions {
	mode: "create" | "edit";
	existingIds: Set<string>;
	initialOrder: number;
	definition?: EventDefinition;
	onSave: (def: EventDefinition) => Promise<void>;
}

export class EventDefinitionModal extends Modal {
	private opts: EventDefinitionModalOptions;

	constructor(app: App, opts: EventDefinitionModalOptions) {
		super(app);
		this.opts = opts;
	}

	onOpen(): void {
		const { contentEl, titleEl } = this;
		contentEl.empty();
		titleEl.setText(this.opts.mode === "edit" ? "编辑事件定义" : "新增事件");

		const existing = this.opts.definition;
		let label = existing?.label ?? "";
		let customId = existing?.id ?? "";
		let description = existing?.description ?? "";
		let color =
			existing?.color ??
			EVENT_COLOR_PALETTE[this.opts.initialOrder % EVENT_COLOR_PALETTE.length];
		let multi = existing?.multi ?? false;

		new Setting(contentEl).setName("显示名称").addText((text) => {
			text.setPlaceholder("例如：洗澡开始、喝咖啡");
			text.setValue(label);
			text.onChange((val) => {
				label = val;
			});
		});

		new Setting(contentEl)
			.setName("底层 ID（稳定不变）")
			.setDesc(
				this.opts.mode === "edit"
					? "已有事件改名不会改变底层 ID，以保护历史数据关联"
					: "可选，建议英文下划线（如 coffee_intake）；留空会自动生成"
			)
			.addText((text) => {
				text.setPlaceholder("自动生成");
				text.setValue(customId);
				if (this.opts.mode === "edit") {
					text.setDisabled(true);
				} else {
					text.onChange((val) => {
						customId = val;
					});
				}
			});

		new Setting(contentEl)
			.setName("事件定义说明（给 Agent 和自己看）")
			.setDesc("明确界定触发时机，写入 config.md 供 Agent 分析时直接理解")
			.addTextArea((ta) => {
				ta.setPlaceholder("例如：以吹完头发走出卫生间为准");
				ta.setValue(description);
				ta.inputEl.rows = 3;
				ta.onChange((val) => {
					description = val;
				});
			});

		new Setting(contentEl)
			.setName("一天常发生多次")
			.setDesc("开启后按钮显示当日次数与最近时间，趋势图默认提供首次/末次/全部切换")
			.addToggle((toggle) => {
				toggle.setValue(multi);
				toggle.onChange((val) => {
					multi = val;
				});
			});

		const colorSetting = new Setting(contentEl).setName("标识颜色");
		const swatchRow = colorSetting.controlEl.createDiv({ cls: "al-swatch-row" });
		const renderSwatches = (): void => {
			swatchRow.empty();
			for (const hex of EVENT_COLOR_PALETTE) {
				const btn = swatchRow.createEl("button", {
					cls: hex === color ? "al-swatch al-swatch-active" : "al-swatch",
					attr: { type: "button", "aria-label": hex },
				});
				btn.style.backgroundColor = hex;
				btn.addEventListener("click", () => {
					color = hex;
					renderSwatches();
				});
			}
		};
		renderSwatches();

		new Setting(contentEl)
			.addButton((btn) => btn.setButtonText("取消").onClick(() => this.close()))
			.addButton((btn) =>
				btn
					.setButtonText("保存")
					.setCta()
					.onClick(() => {
						const trimmedLabel = label.trim();
						if (!trimmedLabel) {
							new Notice("请填写事件名称");
							return;
						}
						let finalId: string;
						if (this.opts.mode === "edit" && existing) {
							finalId = existing.id;
						} else {
							const cleaned = customId
								.trim()
								.toLowerCase()
								.replace(/[^a-z0-9_]+/g, "_")
								.replace(/^_+|_+$/g, "");
							if (cleaned) {
								if (this.opts.existingIds.has(cleaned)) {
									new Notice(`ID "${cleaned}" 已存在，请换一个`);
									return;
								}
								finalId = cleaned;
							} else {
								finalId = slugifyEventId(trimmedLabel, this.opts.existingIds);
							}
						}

						const def: EventDefinition = {
							id: finalId,
							label: trimmedLabel,
							description: description.trim(),
							color,
							multi,
							order: existing?.order ?? this.opts.initialOrder,
							archived: existing?.archived ?? false,
						};
						void this.opts.onSave(def).then(() => this.close());
					})
			);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

export interface DurationPairModalOptions {
	mode: "create" | "edit";
	events: EventDefinition[];
	existingPairIds: Set<string>;
	pair?: DurationPair;
	onSave: (pair: DurationPair) => Promise<void>;
}

export class DurationPairModal extends Modal {
	private opts: DurationPairModalOptions;

	constructor(app: App, opts: DurationPairModalOptions) {
		super(app);
		this.opts = opts;
	}

	onOpen(): void {
		const { contentEl, titleEl } = this;
		contentEl.empty();
		titleEl.setText(this.opts.mode === "edit" ? "编辑配对耗时" : "新增配对耗时");

		const existing = this.opts.pair;
		let label = existing?.label ?? "";
		let startEventId = existing?.startEventId ?? this.opts.events[0]?.id ?? "";
		let endEventId =
			existing?.endEventId ?? this.opts.events[1]?.id ?? this.opts.events[0]?.id ?? "";
		let crossDay = existing?.crossDay ?? false;
		let description = existing?.description ?? "";

		new Setting(contentEl).setName("指标名称").addText((text) => {
			text.setPlaceholder("例如：洗澡耗时、早间启动耗时");
			text.setValue(label);
			text.onChange((val) => {
				label = val;
			});
		});

		new Setting(contentEl).setName("开始事件").addDropdown((dd) => {
			for (const ev of this.opts.events) {
				dd.addOption(ev.id, ev.archived ? `${ev.label}（已归档）` : ev.label);
			}
			dd.setValue(startEventId);
			dd.onChange((val) => {
				startEventId = val;
			});
		});

		new Setting(contentEl).setName("结束事件").addDropdown((dd) => {
			for (const ev of this.opts.events) {
				dd.addOption(ev.id, ev.archived ? `${ev.label}（已归档）` : ev.label);
			}
			dd.setValue(endEventId);
			dd.onChange((val) => {
				endEventId = val;
			});
		});

		new Setting(contentEl)
			.setName("跨逻辑日配对")
			.setDesc("例如“前一日上床 → 当日起床”需开启；同日“洗澡开始 → 洗完吹干”请保持关闭")
			.addToggle((toggle) => {
				toggle.setValue(crossDay);
				toggle.onChange((val) => {
					crossDay = val;
				});
			});

		new Setting(contentEl).setName("说明（可选）").addText((text) => {
			text.setPlaceholder("给 Agent 和自己看的口径说明");
			text.setValue(description);
			text.onChange((val) => {
				description = val;
			});
		});

		new Setting(contentEl)
			.addButton((btn) => btn.setButtonText("取消").onClick(() => this.close()))
			.addButton((btn) =>
				btn
					.setButtonText("保存")
					.setCta()
					.onClick(() => {
						const trimmedLabel = label.trim();
						if (!trimmedLabel || !startEventId || !endEventId) {
							new Notice("请填写名称并选择起止事件");
							return;
						}
						const finalId =
							existing?.id ??
							slugifyEventId(
								`${startEventId}_to_${endEventId}`,
								this.opts.existingPairIds
							);
						const pair: DurationPair = {
							id: finalId,
							label: trimmedLabel,
							startEventId,
							endEventId,
							crossDay,
							description: description.trim(),
						};
						void this.opts.onSave(pair).then(() => this.close());
					})
			);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
