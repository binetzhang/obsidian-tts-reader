import { MarkdownView, Notice, Plugin, TFile } from "obsidian";
import {
	DEFAULT_SETTINGS,
	TtsSettingTab,
	type PluginData,
	type SavedPosition,
	type TtsSettings,
} from "./settings";
import { Player } from "./player";
import { WebSpeechEngine } from "./engines/webspeech";
import { FreeTtsEngine } from "./engines/free";
import { OpenAiTtsEngine } from "./engines/openai";
import { CustomTtsEngine } from "./engines/custom";
import type { TtsEngine } from "./engines/base";

export default class TtsReaderPlugin extends Plugin {
	settings!: TtsSettings;
	player!: Player;
	positions: Record<string, SavedPosition> = {};

	private saveTimer: number | null = null;

	async onload(): Promise<void> {
		await this.loadSettings();

		this.player = new Player(this);

		this.addRibbonIcon("volume-2", "朗读当前笔记", () => this.toggleReading());

		this.addCommand({
			id: "read-note",
			name: "朗读当前笔记（自动续读）",
			callback: () => this.readActive(true),
		});
		this.addCommand({
			id: "read-note-from-start",
			name: "朗读当前笔记（从头开始）",
			callback: () => this.readActive(false),
		});
		this.addCommand({
			id: "read-selection",
			name: "朗读选中文本",
			callback: () => this.readSelection(),
		});
		this.addCommand({
			id: "toggle-pause",
			name: "暂停 / 继续朗读",
			callback: () => {
				if (this.player.isActive()) this.player.togglePause();
				else this.readActive(true);
			},
		});
		this.addCommand({
			id: "stop-reading",
			name: "停止朗读",
			callback: () => this.player.stop(),
		});
		this.addCommand({
			id: "next-chunk",
			name: "朗读：下一段",
			callback: () => this.player.next(),
		});
		this.addCommand({
			id: "prev-chunk",
			name: "朗读：上一段",
			callback: () => this.player.prev(),
		});
		this.addCommand({
			id: "cycle-speed",
			name: "朗读：切换语速",
			callback: () => this.player.cycleSpeed(),
		});

		this.addSettingTab(new TtsSettingTab(this.app, this));

		// 文件列表右键 / 长按：朗读此笔记
		this.registerEvent(
			this.app.workspace.on("file-menu", (menu, file) => {
				if (!(file instanceof TFile) || file.extension !== "md") return;
				menu.addItem((item) =>
					item
						.setTitle("朗读此笔记")
						.setIcon("volume-2")
						.onClick(() => {
							void this.readFile(file);
						}),
				);
			}),
		);

		// 编辑器菜单（移动端长按）：朗读选中文本
		this.registerEvent(
			this.app.workspace.on("editor-menu", (menu, editor) => {
				if (!editor.getSelection().trim()) return;
				menu.addItem((item) =>
					item
						.setTitle("朗读选中文本")
						.setIcon("volume-2")
						.onClick(() => this.readSelection()),
				);
			}),
		);
	}

	onunload(): void {
		this.player?.destroy();
		void this.flushSave();
	}

	createEngine(): TtsEngine {
		const settings = this.settings;
		if (settings.engine === "openai") {
			return new OpenAiTtsEngine(() => ({
				baseUrl: settings.openai.baseUrl,
				apiKey: settings.openai.apiKey,
				model: settings.openai.model,
				voice: settings.openai.voice,
				format: settings.openai.format,
				speed: settings.rate,
			}));
		}
		if (settings.engine === "free") {
			return new FreeTtsEngine(() => settings.freeProvider);
		}
		if (settings.engine === "custom") {
			return new CustomTtsEngine(() => settings.customTts, () => ({
				lang: settings.lang || "zh-CN",
				rate: settings.rate,
				pitch: settings.pitch,
				volume: settings.volume,
				voiceURI: settings.voiceURI,
			}));
		}
		return new WebSpeechEngine();
	}

	async testOpenAi(): Promise<string> {
		const engine = new OpenAiTtsEngine(() => ({
			baseUrl: this.settings.openai.baseUrl,
			apiKey: this.settings.openai.apiKey,
			model: this.settings.openai.model,
			voice: this.settings.openai.voice,
			format: this.settings.openai.format,
			speed: this.settings.rate,
		}));
		try {
			return await engine.test();
		} finally {
			engine.dispose();
		}
	}

	async testCustomTts(): Promise<string> {
		const engine = new CustomTtsEngine(() => this.settings.customTts, () => ({
			lang: this.settings.lang || "zh-CN",
			rate: this.settings.rate,
			pitch: this.settings.pitch,
			volume: this.settings.volume,
			voiceURI: this.settings.voiceURI,
		}));
		try {
			return await engine.test();
		} finally {
			engine.dispose();
		}
	}

	getPosition(path: string): SavedPosition | null {
		return this.positions[path] ?? null;
	}

	setPosition(path: string, position: SavedPosition): void {
		this.positions[path] = position;
		const keys = Object.keys(this.positions);
		if (keys.length > 300) {
			keys.sort((a, b) => (this.positions[a]?.at ?? 0) - (this.positions[b]?.at ?? 0));
			for (const key of keys.slice(0, keys.length - 300)) {
				delete this.positions[key];
			}
		}
		this.saveSettings();
	}

	clearPositions(): void {
		this.positions = {};
		this.saveSettings();
	}

	async loadSettings(): Promise<void> {
		const raw = (await this.loadData()) as PluginData | null;
		this.settings = Object.assign({}, DEFAULT_SETTINGS, raw?.settings ?? {});
		this.settings.openai = Object.assign(
			{},
			DEFAULT_SETTINGS.openai,
			raw?.settings?.openai ?? {},
		);
		this.positions = raw?.positions ?? {};
	}

	saveSettings(): void {
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		this.saveTimer = window.setTimeout(() => {
			this.saveTimer = null;
			void this.persist();
		}, 300);
	}

	async flushSave(): Promise<void> {
		if (this.saveTimer !== null) {
			window.clearTimeout(this.saveTimer);
			this.saveTimer = null;
		}
		await this.persist();
	}

	private async persist(): Promise<void> {
		await this.saveData({ settings: this.settings, positions: this.positions });
	}

	private toggleReading(): void {
		if (this.player.isActive()) this.player.togglePause();
		else this.readActive(true);
	}

	private readActive(resume: boolean): void {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!view) {
			new Notice("请先打开一篇 Markdown 笔记。");
			return;
		}

		const text = view.editor.getValue();
		const file = view.file;
		const title = file?.basename ?? "当前笔记";
		this.player.start(text, { title, path: file?.path, resume: resume && !!file });
	}

	private readSelection(): void {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!view) {
			new Notice("请先打开一篇 Markdown 笔记。");
			return;
		}
		const selection = view.editor.getSelection();
		if (!selection.trim()) {
			new Notice("没有选中文字。");
			return;
		}
		this.player.start(selection, {
			title: `选中内容${view.file ? `（${view.file.basename}）` : ""}`,
			resume: false,
		});
	}

	private async readFile(file: TFile): Promise<void> {
		try {
			const text = await this.app.vault.cachedRead(file);
			this.player.start(text, {
				title: file.basename,
				path: file.path,
				resume: true,
			});
		} catch (error) {
			new Notice(`读取笔记失败：${String(error)}`);
		}
	}
}
