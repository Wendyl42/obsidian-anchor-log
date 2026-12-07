import { TFile, TFolder, normalizePath } from "obsidian";
import type { App } from "obsidian";
import type { VaultStorageBackend } from "./repository.ts";

export class ObsidianVaultBackend implements VaultStorageBackend {
	private app: App;

	constructor(app: App) {
		this.app = app;
	}

	normalizePath(path: string): string {
		return normalizePath(path);
	}

	async exists(path: string): Promise<boolean> {
		const norm = normalizePath(path);
		return this.app.vault.getAbstractFileByPath(norm) !== null;
	}

	async ensureFolder(folderPath: string): Promise<void> {
		const norm = normalizePath(folderPath);
		if (!norm) return;
		const parts = norm.split("/").filter(Boolean);
		let current = "";
		for (const part of parts) {
			current = current ? `${current}/${part}` : part;
			const existing = this.app.vault.getAbstractFileByPath(current);
			if (!existing) {
				try {
					await this.app.vault.createFolder(current);
				} catch {
					// Ignore race if folder was just created by sync or parallel call.
				}
			}
		}
	}

	async readFile(path: string): Promise<string | null> {
		const norm = normalizePath(path);
		const file = this.app.vault.getAbstractFileByPath(norm);
		if (file instanceof TFile) {
			return this.app.vault.read(file);
		}
		return null;
	}

	async writeFile(path: string, content: string): Promise<void> {
		const norm = normalizePath(path);
		const file = this.app.vault.getAbstractFileByPath(norm);
		if (file instanceof TFile) {
			await this.app.vault.modify(file, content);
		} else {
			await this.app.vault.create(norm, content);
		}
	}

	async processFile(path: string, updater: (current: string) => string): Promise<void> {
		const norm = normalizePath(path);
		const file = this.app.vault.getAbstractFileByPath(norm);
		if (file instanceof TFile) {
			await this.app.vault.process(file, updater);
		} else {
			await this.app.vault.create(norm, updater(""));
		}
	}

	async listMarkdownBasenames(folderPath: string): Promise<string[]> {
		const norm = normalizePath(folderPath);
		const folder = this.app.vault.getAbstractFileByPath(norm);
		if (!(folder instanceof TFolder)) {
			return [];
		}
		const names: string[] = [];
		for (const child of folder.children) {
			if (child instanceof TFile && child.extension === "md") {
				names.push(child.basename);
			}
		}
		return names;
	}
}
