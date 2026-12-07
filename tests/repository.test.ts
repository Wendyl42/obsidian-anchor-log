import test from "node:test";
import assert from "node:assert/strict";
import { AnchorRepository } from "../src/repository.ts";
import type { VaultStorageBackend } from "../src/repository.ts";
import type { EventRecord } from "../src/types.ts";

class InMemoryVaultBackend implements VaultStorageBackend {
	files = new Map<string, string>();
	folders = new Set<string>();

	normalizePath(path: string): string {
		return path.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/|\/$/g, "");
	}

	async exists(path: string): Promise<boolean> {
		return this.files.has(this.normalizePath(path));
	}

	async ensureFolder(folderPath: string): Promise<void> {
		this.folders.add(this.normalizePath(folderPath));
	}

	async readFile(path: string): Promise<string | null> {
		return this.files.get(this.normalizePath(path)) ?? null;
	}

	async writeFile(path: string, content: string): Promise<void> {
		this.files.set(this.normalizePath(path), content);
	}

	async processFile(path: string, updater: (current: string) => string): Promise<void> {
		const norm = this.normalizePath(path);
		const current = this.files.get(norm) ?? "";
		this.files.set(norm, updater(current));
	}

	async listMarkdownBasenames(folderPath: string): Promise<string[]> {
		const prefix = `${this.normalizePath(folderPath)}/`;
		const names: string[] = [];
		for (const key of this.files.keys()) {
			if (!key.startsWith(prefix)) continue;
			const rest = key.slice(prefix.length);
			if (!rest.includes("/") && rest.endsWith(".md")) {
				names.push(rest.slice(0, -3));
			}
		}
		return names;
	}
}

test("AnchorRepository initializes config, appends, edits across months, and deletes cleanly", async () => {
	const backend = new InMemoryVaultBackend();
	const repo = new AnchorRepository(backend, "_DATA/behavior-log");

	const cfg = await repo.loadConfig();
	assert.equal(cfg.dayCutoffHour, 4);
	assert.ok(await backend.exists("_DATA/behavior-log/config.md"));

	const rec: EventRecord = {
		id: "evt_dec_end",
		kind: "event",
		ts: "2027-01-01T00:40:00+08:00",
		tz: "Asia/Shanghai",
		day: "2027-01-01",
		event: "bedtime",
		note: "",
		backfilled: false,
	};
	await repo.appendEvent(rec);
	assert.equal((await repo.loadMonth("2027-01")).events.length, 1);

	// Reassign logical day from 2027-01-01 back to 2026-12-31 (cross-month move)
	await repo.updateEvent("2027-01-01", { ...rec, day: "2026-12-31", note: "跨年熬夜" });

	const jan = await repo.loadMonth("2027-01");
	const dec = await repo.loadMonth("2026-12");
	assert.equal(jan.events.length, 0);
	assert.equal(dec.events.length, 1);
	assert.equal(dec.events[0].note, "跨年熬夜");

	await repo.upsertDayNote("2026-12-31", "跨年夜");
	assert.equal((await repo.loadMonth("2026-12")).dayNotes.get("2026-12-31")?.note, "跨年夜");

	// Clearing day note removes it cleanly
	await repo.upsertDayNote("2026-12-31", "   ");
	assert.equal((await repo.loadMonth("2026-12")).dayNotes.has("2026-12-31"), false);

	await repo.deleteEvent("2026-12-31", "evt_dec_end");
	assert.equal((await repo.loadMonth("2026-12")).events.length, 0);
});

test("AnchorRepository serializes rapid concurrent writes to the same monthly file", async () => {
	const backend = new InMemoryVaultBackend();
	const repo = new AnchorRepository(backend, "_DATA/behavior-log");

	const writes: Promise<void>[] = [];
	for (let i = 0; i < 6; i++) {
		writes.push(
			repo.appendEvent({
				id: `evt_burst_${i}`,
				kind: "event",
				ts: `2026-12-07T09:0${i}:00+08:00`,
				tz: "Asia/Shanghai",
				day: "2026-12-07",
				event: "meal_end",
				note: "",
				backfilled: false,
			})
		);
	}
	await Promise.all(writes);

	const dec = await repo.loadMonth("2026-12");
	assert.equal(dec.events.length, 6);
});
