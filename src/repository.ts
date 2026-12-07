import { createDefaultConfig } from "./types.ts";
import type { AnchorConfig, DayNoteRecord, EventRecord, MonthlyLogData } from "./types.ts";
import {
	parseConfigMarkdown,
	parseMonthlyMarkdown,
	serializeConfigMarkdown,
	serializeMonthlyMarkdown,
} from "./storage.ts";
import {
	addCalendarDays,
	formatLocalIso,
	getMonthKey,
	listMonthsInRange,
} from "./time.ts";

export interface VaultStorageBackend {
	normalizePath(path: string): string;
	exists(path: string): Promise<boolean>;
	ensureFolder(folderPath: string): Promise<void>;
	readFile(path: string): Promise<string | null>;
	writeFile(path: string, content: string): Promise<void>;
	processFile(path: string, updater: (current: string) => string): Promise<void>;
	listMarkdownBasenames(folderPath: string): Promise<string[]>;
}

const MONTH_BASENAME_RE = /^\d{4}-\d{2}$/;

export class AnchorRepository {
	private backend: VaultStorageBackend;
	private dataDir: string;
	private writeQueues: Map<string, Promise<void>>;

	constructor(backend: VaultStorageBackend, dataDir: string) {
		this.backend = backend;
		this.dataDir = this.cleanDir(dataDir);
		this.writeQueues = new Map();
	}

	private cleanDir(dir: string): string {
		const trimmed = dir.trim().replace(/^\/+|\/+$/g, "");
		return this.backend.normalizePath(trimmed || "_DATA/behavior-log");
	}

	getDataDir(): string {
		return this.dataDir;
	}

	setDataDir(dir: string): void {
		this.dataDir = this.cleanDir(dir);
	}

	getConfigPath(): string {
		return this.backend.normalizePath(`${this.dataDir}/config.md`);
	}

	getMonthPath(monthKey: string): string {
		return this.backend.normalizePath(`${this.dataDir}/${monthKey}.md`);
	}

	isManagedPath(path: string): boolean {
		const norm = this.backend.normalizePath(path);
		return norm === this.dataDir || norm.startsWith(`${this.dataDir}/`);
	}

	private enqueueWrite<T>(path: string, task: () => Promise<T>): Promise<T> {
		const prev = this.writeQueues.get(path) ?? Promise.resolve();
		let release!: () => void;
		const nextLock = new Promise<void>((resolve) => {
			release = resolve;
		});
		const chained = prev.then(() => nextLock);
		this.writeQueues.set(path, chained);

		return prev
			.catch(() => undefined)
			.then(task)
			.finally(() => {
				release();
				if (this.writeQueues.get(path) === chained) {
					this.writeQueues.delete(path);
				}
			});
	}

	async loadConfig(): Promise<AnchorConfig> {
		const path = this.getConfigPath();
		const content = await this.backend.readFile(path);
		if (content !== null) {
			const parsed = parseConfigMarkdown(content);
			if (parsed) return parsed;
		}

		const defaults = createDefaultConfig();
		if (content === null) {
			await this.saveConfig(defaults);
		}
		return defaults;
	}

	async saveConfig(config: AnchorConfig): Promise<void> {
		const path = this.getConfigPath();
		await this.enqueueWrite(path, async () => {
			await this.backend.ensureFolder(this.dataDir);
			const content = serializeConfigMarkdown(config, formatLocalIso());
			await this.backend.writeFile(path, content);
		});
	}

	async loadMonth(monthKey: string): Promise<MonthlyLogData> {
		const path = this.getMonthPath(monthKey);
		const content = await this.backend.readFile(path);
		if (content === null) {
			return { events: [], dayNotes: new Map(), malformedLines: 0 };
		}
		return parseMonthlyMarkdown(content);
	}

	async listAvailableMonths(): Promise<string[]> {
		const names = await this.backend.listMarkdownBasenames(this.dataDir);
		return names.filter((name) => MONTH_BASENAME_RE.test(name)).sort();
	}

	async loadMonths(monthKeys: string[]): Promise<MonthlyLogData> {
		const uniqueMonths = Array.from(new Set(monthKeys)).sort();
		const mergedEvents = new Map<string, EventRecord>();
		const mergedDayNotes = new Map<string, DayNoteRecord>();
		let malformedLines = 0;

		for (const monthKey of uniqueMonths) {
			const data = await this.loadMonth(monthKey);
			malformedLines += data.malformedLines;
			for (const ev of data.events) {
				mergedEvents.set(ev.id, ev);
			}
			for (const [day, note] of data.dayNotes.entries()) {
				mergedDayNotes.set(day, note);
			}
		}

		const events = Array.from(mergedEvents.values()).sort((a, b) =>
			Date.parse(a.ts) - Date.parse(b.ts) || a.id.localeCompare(b.id)
		);
		return { events, dayNotes: mergedDayNotes, malformedLines };
	}

	async loadRange(startDay: string, endDay: string, includePreviousDay = false): Promise<MonthlyLogData> {
		const effectiveStart = includePreviousDay ? addCalendarDays(startDay, -1) : startDay;
		const months = listMonthsInRange(effectiveStart, endDay);
		return this.loadMonths(months);
	}

	async loadAll(): Promise<MonthlyLogData> {
		const months = await this.listAvailableMonths();
		return this.loadMonths(months);
	}

	private async mutateMonth(
		monthKey: string,
		mutator: (data: MonthlyLogData) => void
	): Promise<void> {
		const path = this.getMonthPath(monthKey);
		await this.enqueueWrite(path, async () => {
			await this.backend.ensureFolder(this.dataDir);
			const exists = await this.backend.exists(path);
			if (!exists) {
				const initial: MonthlyLogData = {
					events: [],
					dayNotes: new Map(),
					malformedLines: 0,
				};
				mutator(initial);
				const serialized = serializeMonthlyMarkdown(monthKey, initial.events, initial.dayNotes);
				await this.backend.writeFile(path, serialized);
				return;
			}

			await this.backend.processFile(path, (current) => {
				const parsed = parseMonthlyMarkdown(current);
				mutator(parsed);
				return serializeMonthlyMarkdown(monthKey, parsed.events, parsed.dayNotes);
			});
		});
	}

	async appendEvent(record: EventRecord): Promise<void> {
		const monthKey = getMonthKey(record.day);
		await this.mutateMonth(monthKey, (data) => {
			const idx = data.events.findIndex((e) => e.id === record.id);
			if (idx >= 0) {
				data.events[idx] = record;
			} else {
				data.events.push(record);
			}
		});
	}

	async updateEvent(previousDay: string, updatedRecord: EventRecord): Promise<void> {
		const oldMonth = getMonthKey(previousDay);
		const newMonth = getMonthKey(updatedRecord.day);
		const stamped: EventRecord = {
			...updatedRecord,
			updated: formatLocalIso(),
		};

		if (oldMonth === newMonth) {
			await this.mutateMonth(newMonth, (data) => {
				const idx = data.events.findIndex((e) => e.id === stamped.id);
				if (idx >= 0) {
					data.events[idx] = stamped;
				} else {
					data.events.push(stamped);
				}
			});
			return;
		}

		// Cross-month logical day change: write to destination first, then remove from source.
		await this.mutateMonth(newMonth, (data) => {
			const idx = data.events.findIndex((e) => e.id === stamped.id);
			if (idx >= 0) {
				data.events[idx] = stamped;
			} else {
				data.events.push(stamped);
			}
		});
		await this.mutateMonth(oldMonth, (data) => {
			data.events = data.events.filter((e) => e.id !== stamped.id);
		});
	}

	async deleteEvent(day: string, recordId: string): Promise<void> {
		const monthKey = getMonthKey(day);
		await this.mutateMonth(monthKey, (data) => {
			data.events = data.events.filter((e) => e.id !== recordId);
		});
	}

	async upsertDayNote(day: string, note: string): Promise<void> {
		const monthKey = getMonthKey(day);
		const trimmed = note.trim();
		await this.mutateMonth(monthKey, (data) => {
			if (!trimmed) {
				data.dayNotes.delete(day);
			} else {
				data.dayNotes.set(day, {
					id: `day_${day}`,
					kind: "day_note",
					day,
					note: trimmed,
					updated: formatLocalIso(),
				});
			}
		});
	}
}
