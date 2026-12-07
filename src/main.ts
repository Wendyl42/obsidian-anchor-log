import { Plugin } from "obsidian";
import type { TAbstractFile } from "obsidian";
import { DEFAULT_LOCAL_SETTINGS } from "./types.ts";
import type { LocalPluginSettings } from "./types.ts";
import { ObsidianVaultBackend } from "./obsidian-backend.ts";
import { AnchorRepository } from "./repository.ts";
import { AnchorLogSettingTab } from "./settings.ts";
import { ANCHOR_LOG_VIEW_TYPE, AnchorLogView } from "./view.ts";

export default class AnchorLogPlugin extends Plugin {
	settings: LocalPluginSettings = { ...DEFAULT_LOCAL_SETTINGS };
	repo!: AnchorRepository;
	private syncRefreshTimer: number | null = null;

	async onload(): Promise<void> {
		await this.loadSettings();

		const backend = new ObsidianVaultBackend(this.app);
		this.repo = new AnchorRepository(backend, this.settings.dataDir);

		this.registerView(
			ANCHOR_LOG_VIEW_TYPE,
			(leaf) => new AnchorLogView(leaf, this.repo)
		);

		this.addRibbonIcon("anchor", "打开 Anchor Log", () => {
			void this.activateView();
		});

		this.addCommand({
			id: "open-anchor-log",
			name: "打开 Anchor Log 面板",
			callback: () => {
				void this.activateView();
			},
		});

		this.addCommand({
			id: "backfill-anchor-event",
			name: "补记一条关键行为事件",
			callback: () => {
				void this.activateView().then((view) => view?.openBackfillModal());
			},
		});

		this.addSettingTab(new AnchorLogSettingTab(this.app, this));

		const onVaultChange = (file: TAbstractFile): void => {
			if (this.repo.isManagedPath(file.path)) {
				this.scheduleRefreshFromSync();
			}
		};
		this.registerEvent(this.app.vault.on("modify", onVaultChange));
		this.registerEvent(this.app.vault.on("create", onVaultChange));
		this.registerEvent(this.app.vault.on("delete", onVaultChange));
		this.registerEvent(
			this.app.vault.on("rename", (file, oldPath) => {
				if (this.repo.isManagedPath(file.path) || this.repo.isManagedPath(oldPath)) {
					this.scheduleRefreshFromSync();
				}
			})
		);
	}

	onunload(): void {
		if (this.syncRefreshTimer !== null) {
			window.clearTimeout(this.syncRefreshTimer);
			this.syncRefreshTimer = null;
		}
	}

	async loadSettings(): Promise<void> {
		const raw = (await this.loadData()) as Partial<LocalPluginSettings> | null;
		this.settings = {
			...DEFAULT_LOCAL_SETTINGS,
			...(raw ?? {}),
		};
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
		if (this.repo) {
			this.repo.setDataDir(this.settings.dataDir);
			await this.refreshOpenViews();
		}
	}

	private scheduleRefreshFromSync(): void {
		if (this.syncRefreshTimer !== null) {
			window.clearTimeout(this.syncRefreshTimer);
		}
		this.syncRefreshTimer = window.setTimeout(() => {
			this.syncRefreshTimer = null;
			void this.refreshOpenViews();
		}, 350);
	}

	async refreshOpenViews(): Promise<void> {
		const leaves = this.app.workspace.getLeavesOfType(ANCHOR_LOG_VIEW_TYPE);
		for (const leaf of leaves) {
			if (leaf.view instanceof AnchorLogView) {
				await leaf.view.refresh();
			}
		}
	}

	async activateView(): Promise<AnchorLogView | null> {
		const { workspace } = this.app;
		let leaf = workspace.getLeavesOfType(ANCHOR_LOG_VIEW_TYPE)[0];
		if (!leaf) {
			leaf = workspace.getLeaf("tab");
			await leaf.setViewState({
				type: ANCHOR_LOG_VIEW_TYPE,
				active: true,
			});
		}
		await workspace.revealLeaf(leaf);
		return leaf.view instanceof AnchorLogView ? leaf.view : null;
	}
}
