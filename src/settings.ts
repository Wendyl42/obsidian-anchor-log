import { Notice, PluginSettingTab, Setting } from "obsidian";
import type { App } from "obsidian";
import type AnchorLogPlugin from "./main.ts";
import { DEFAULT_DATA_DIR } from "./types.ts";

export class AnchorLogSettingTab extends PluginSettingTab {
	private plugin: AnchorLogPlugin;

	constructor(app: App, plugin: AnchorLogPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl)
			.setName("数据目录（Vault 相对路径）")
			.setDesc(
				"存放 config.md 与按月日志 YYYY-MM.md 的目录。事件定义、说明与换日时间保存在目录内的 config.md 中，会随官方 Obsidian Sync 自动同步到各设备。"
			)
			.addText((text) => {
				text.setPlaceholder(DEFAULT_DATA_DIR);
				text.setValue(this.plugin.settings.dataDir);
				text.onChange((val) => {
					const cleaned = val.trim() || DEFAULT_DATA_DIR;
					this.plugin.settings.dataDir = cleaned;
					void this.plugin.saveSettings();
				});
			});

		new Setting(containerEl)
			.setName("打开 Anchor Log 面板")
			.setDesc("可在独立标签页中固定（Pin），直接进行打卡、查看趋势图以及增删改事件定义。")
			.addButton((btn) =>
				btn
					.setButtonText("打开面板")
					.setCta()
					.onClick(() => {
						void this.plugin.activateView();
					})
			);

		new Setting(containerEl)
			.setName("重新初始化默认配置（如目录为空）")
			.setDesc("若当前数据目录下还没有 config.md，会写入默认事件模板。")
			.addButton((btn) =>
				btn.setButtonText("检查/初始化").onClick(() => {
					void this.plugin.repo.loadConfig().then(() => {
						new Notice(`配置已就绪：${this.plugin.repo.getConfigPath()}`);
						return this.plugin.refreshOpenViews();
					});
				})
			);
	}
}
