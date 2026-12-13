import { App, Notice, Platform, PluginSettingTab, Setting } from "obsidian";
import type TtsReaderPlugin from "./main";
import type { FreeProvider } from "./engines/free";
import type { CustomTtsConfig } from "./engines/custom";

export type EngineId = "system" | "free" | "openai" | "custom";

export interface OpenAiSettings {
	baseUrl: string;
	apiKey: string;
	model: string;
	voice: string;
	format: string;
}

export interface TtsSettings {
	engine: EngineId;
	freeProvider: FreeProvider;
	lang: string;
	rate: number;
	pitch: number;
	volume: number;
	voiceURI: string;
	resume: boolean;
	chunkChars: number;
	skipFrontmatter: boolean;
	skipCodeBlocks: boolean;
	skipMath: boolean;
	skipUrls: boolean;
	readHeadings: boolean;
	openai: OpenAiSettings;
	customTts: CustomTtsConfig;
}

export interface SavedPosition {
	index: number;
	snippet: string;
	at: number;
}

export interface PluginData {
	settings?: Partial<TtsSettings>;
	positions?: Record<string, SavedPosition>;
}

export const DEFAULT_SETTINGS: TtsSettings = {
	engine: Platform.isMobile ? "free" : "system",
	freeProvider: "baidu",
	lang: "zh-CN",
	rate: 1,
	pitch: 1,
	volume: 1,
	voiceURI: "",
	resume: true,
	chunkChars: 0,
	skipFrontmatter: true,
	skipCodeBlocks: true,
	skipMath: true,
	skipUrls: true,
	readHeadings: true,
	openai: {
		baseUrl: "https://api.openai.com/v1",
		apiKey: "",
		model: "tts-1",
		voice: "alloy",
		format: "mp3",
	},
	customTts: {
		url: "",
		method: "GET",
		query: "",
		bodyTextKey: "",
		headers: "",
		format: "mp3",
		rateParam: "",
		voiceParam: "",
	},
};

export class TtsSettingTab extends PluginSettingTab {
	private voicesBound = false;
	private voicesTimer: number | null = null;

	private readonly onVoicesChanged = () => {
		if (this.voicesTimer !== null) window.clearTimeout(this.voicesTimer);
		this.voicesTimer = window.setTimeout(() => {
			this.voicesTimer = null;
			if (this.voicesBound) this.display();
		}, 400);
	};

	constructor(
		app: App,
		private readonly plugin: TtsReaderPlugin,
	) {
		super(app, plugin);
	}

	hide(): void {
		if (this.voicesTimer !== null) {
			window.clearTimeout(this.voicesTimer);
			this.voicesTimer = null;
		}
		if (this.voicesBound) {
			window.speechSynthesis?.removeEventListener("voiceschanged", this.onVoicesChanged);
			this.voicesBound = false;
		}
	}

	display(): void {
		const { containerEl } = this;
		const settings = this.plugin.settings;
		containerEl.empty();

		containerEl.createEl("h2", { text: "朗读设置" });
		containerEl.createEl("p", {
			cls: "setting-item-description",
			text:
				"提示：Android 的 Obsidian 使用系统 WebView，通常不支持 Web Speech（系统语音）。" +
				"若点击朗读没有声音，请使用“在线语音（免密钥）”或配置一个 OpenAI 兼容接口。",
		});

		new Setting(containerEl)
			.setName("语音引擎")
			.setDesc("选择用哪种方式把文字变成声音。")
			.addDropdown((dropdown) =>
				dropdown
					.addOption("free", "在线语音（免密钥，推荐安卓）")
					.addOption("system", "系统语音（Web Speech）")
					.addOption("openai", "OpenAI 兼容接口")
					.addOption("custom", "自定义接口（任意 TTS 服务）")
					.setValue(settings.engine)
					.onChange((value) => {
						settings.engine = value as EngineId;
						this.plugin.saveSettings();
						this.plugin.player.reloadEngine();
						this.display();
					}),
			);

		if (settings.engine === "free") this.renderFreeEngine(containerEl);
		if (settings.engine === "system") this.renderSystemEngine(containerEl);
		if (settings.engine === "openai") this.renderOpenAiEngine(containerEl);
		if (settings.engine === "custom") this.renderCustomEngine(containerEl);

		containerEl.createEl("h3", { text: "播放" });

		new Setting(containerEl)
			.setName("语速")
			.setDesc(`当前：${settings.rate.toFixed(2)} 倍。播放时也可以用悬浮条上的倍速按钮切换。`)
			.addSlider((slider) =>
				slider
					.setLimits(0.5, 2, 0.05)
					.setValue(settings.rate)
					.setDynamicTooltip()
					.onChange((value) => {
						settings.rate = value;
						this.plugin.saveSettings();
						this.plugin.player.updateSpeedLabel();
					}),
			);

		new Setting(containerEl)
			.setName("音调")
			.setDesc("仅系统语音支持音调调节。")
			.addSlider((slider) =>
				slider
					.setLimits(0.5, 2, 0.05)
					.setValue(settings.pitch)
					.setDynamicTooltip()
					.onChange((value) => {
						settings.pitch = value;
						this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("音量")
			.addSlider((slider) =>
				slider
					.setLimits(0, 1, 0.05)
					.setValue(settings.volume)
					.setDynamicTooltip()
					.onChange((value) => {
						settings.volume = value;
						this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("断点续读")
			.setDesc("重新打开同一篇笔记时，从上次停下的位置继续。")
			.addToggle((toggle) =>
				toggle.setValue(settings.resume).onChange((value) => {
					settings.resume = value;
					this.plugin.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName("清除续读记录")
			.setDesc("删除所有笔记的朗读进度，下次从开头读。")
			.addButton((button) =>
				button.setButtonText("清除").setWarning().onClick(() => {
					this.plugin.clearPositions();
					new Notice("已清除续读记录");
				}),
			);

		new Setting(containerEl)
			.setName("每段字数")
			.setDesc("0 表示自动（按所选引擎决定）。调小可以更快开始、更细地定位。")
			.addText((text) =>
				text
					.setPlaceholder("0 = 自动")
					.setValue(String(settings.chunkChars))
					.onChange((value) => {
						const parsed = Number.parseInt(value, 10);
						settings.chunkChars = Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 2000) : 0;
						this.plugin.saveSettings();
					}),
			);

		containerEl.createEl("h3", { text: "文本处理" });

		this.addToggle(containerEl, "跳过 frontmatter", "不朗读笔记顶部的 YAML 属性。", "skipFrontmatter");
		this.addToggle(containerEl, "跳过代码块", "不朗读 ``` 代码块里的内容。", "skipCodeBlocks");
		this.addToggle(containerEl, "跳过数学公式", "不朗读 $...$ 与 $$...$$ 公式。", "skipMath");
		this.addToggle(containerEl, "跳过网址", "不朗读 http(s) 链接地址。", "skipUrls");
		this.addToggle(containerEl, "朗读标题", "朗读 # 标题文字（否则直接跳过标题行）。", "readHeadings");

		containerEl.createEl("h3", { text: "试听" });

		new Setting(containerEl)
			.setName("试听当前设置")
			.setDesc("用一句话检查引擎是否正常。")
			.addButton((button) =>
				button
					.setButtonText("播放")
					.setCta()
					.onClick(() => {
						void this.plugin.player.preview();
					}),
			)
			.addButton((button) =>
				button.setButtonText("停止").onClick(() => {
					this.plugin.player.stop();
				}),
			);

		containerEl.createEl("h3", { text: "安卓使用提示" });
		const tips = containerEl.createEl("ul", { cls: "tts-tips" });
		tips.createEl("li", { text: "系统语音：先在手机“设置 → 辅助功能 → 文字转语音”中安装并选中一个中文语音（如 Google 语音服务 / 讯飞）。" });
		tips.createEl("li", { text: "在线语音：无需密钥，直接可用；接口由第三方提供，若失败可稍后重试或切换引擎。" });
		tips.createEl("li", { text: "OpenAI 兼容接口：适合想要固定音色、或笔记较长时的稳定朗读，需要网络与 API Key。" });

		if (settings.engine === "system") this.bindVoices();
	}

	private bindVoices(): void {
		if (this.voicesBound) return;
		if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
		window.speechSynthesis.addEventListener("voiceschanged", this.onVoicesChanged);
		this.voicesBound = true;
	}

	private addToggle(
		containerEl: HTMLElement,
		name: string,
		desc: string,
		key: "skipFrontmatter" | "skipCodeBlocks" | "skipMath" | "skipUrls" | "readHeadings",
	): void {
		new Setting(containerEl)
			.setName(name)
			.setDesc(desc)
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings[key]).onChange((value) => {
					this.plugin.settings[key] = value;
					this.plugin.saveSettings();
				}),
			);
	}

	private renderFreeEngine(containerEl: HTMLElement): void {
		new Setting(containerEl)
			.setName("语音来源")
			.setDesc("百度中文更自然；有道作为备用。两者都无需密钥。")
			.addDropdown((dropdown) =>
				dropdown
					.addOption("baidu", "百度（推荐）")
					.addOption("youdao", "有道（备用）")
					.setValue(this.plugin.settings.freeProvider)
					.onChange((value) => {
						this.plugin.settings.freeProvider = value as FreeProvider;
						this.plugin.saveSettings();
					}),
			);
		containerEl.createEl("p", {
			cls: "setting-item-description",
			text:
				"在线语音通过 Obsidian 的原生请求获取音频，因此安卓上不会被 CORS 拦截；接口由第三方提供，可能限流或失效，仅供个人自用。",
		});
	}

	private renderSystemEngine(containerEl: HTMLElement): void {
		const settings = this.plugin.settings;
		const synth = typeof window !== "undefined" && "speechSynthesis" in window ? window.speechSynthesis : null;
		const voices = synth ? synth.getVoices() : [];
		const prefix = (settings.lang || "zh").slice(0, 2).toLowerCase();
		const matching = voices.filter((voice) =>
			voice.lang.toLowerCase().replace("_", "-").startsWith(prefix),
		);
		const options = matching.length ? matching : voices;

		new Setting(containerEl)
			.setName("语音")
			.setDesc(
				voices.length
					? matching.length
						? "选择朗读使用的声音。"
						: "没有找到与当前语言匹配的语音，下面列出了系统里的全部语音。"
					: "系统还没有提供语音列表。安卓上通常表示 WebView 不支持系统语音，请改用其他引擎。",
			)
			.addDropdown((dropdown) => {
				dropdown.addOption("", "自动选择");
				for (const voice of options) {
					dropdown.addOption(voice.voiceURI, `${voice.name} (${voice.lang})`);
				}
				dropdown.setValue(settings.voiceURI);
				dropdown.onChange((value) => {
					settings.voiceURI = value;
					this.plugin.saveSettings();
				});
			});

		new Setting(containerEl)
			.setName("语言")
			.setDesc("例如 zh-CN、zh-TW、en-US。")
			.addText((text) =>
				text
					.setPlaceholder("zh-CN")
					.setValue(settings.lang)
					.onChange((value) => {
						settings.lang = value.trim() || "zh-CN";
						this.plugin.saveSettings();
					}),
			);
	}

	private renderOpenAiEngine(containerEl: HTMLElement): void {
		const openai = this.plugin.settings.openai;

		new Setting(containerEl)
			.setName("接口地址")
			.setDesc("形如 https://api.openai.com/v1，插件会自动补 /audio/speech；也可以直接填完整地址。")
			.addText((text) =>
				text
					.setPlaceholder("https://api.openai.com/v1")
					.setValue(openai.baseUrl)
					.onChange((value) => {
						openai.baseUrl = value.trim();
						this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("API Key")
			.setDesc("本地服务不需要可留空。")
			.addText((text) => {
				text.inputEl.type = "password";
				text
					.setPlaceholder("sk-...")
					.setValue(openai.apiKey)
					.onChange((value) => {
						openai.apiKey = value.trim();
						this.plugin.saveSettings();
					});
			});

		new Setting(containerEl)
			.setName("模型")
			.setDesc("例如 tts-1、tts-1-hd、gpt-4o-mini-tts，或服务商提供的模型名。")
			.addText((text) =>
				text
					.setPlaceholder("tts-1")
					.setValue(openai.model)
					.onChange((value) => {
						openai.model = value.trim() || "tts-1";
						this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("音色")
			.setDesc("OpenAI 常见值：alloy、echo、fable、onyx、nova、shimmer；其他服务见其文档。")
			.addText((text) =>
				text
					.setPlaceholder("alloy")
					.setValue(openai.voice)
					.onChange((value) => {
						openai.voice = value.trim() || "alloy";
						this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("音频格式")
			.addDropdown((dropdown) =>
				dropdown
					.addOption("mp3", "mp3（兼容性最好）")
					.addOption("wav", "wav")
					.addOption("opus", "opus")
					.addOption("aac", "aac")
					.addOption("flac", "flac")
					.setValue(openai.format)
					.onChange((value) => {
						openai.format = value;
						this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("测试接口")
			.setDesc("合成一句测试语音，确认地址、Key、模型、音色是否可用。")
			.addButton((button) =>
				button.setButtonText("测试").onClick(async () => {
					button.setDisabled(true);
					button.setButtonText("测试中…");
					try {
						const message = await this.plugin.testOpenAi();
						new Notice(message, 8000);
					} catch (error) {
						const text = error instanceof Error ? error.message : String(error);
						new Notice(`测试失败：${text}`, 10000);
					} finally {
						button.setDisabled(false);
						button.setButtonText("测试");
					}
				}),
			);

		containerEl.createEl("p", {
			cls: "setting-item-description",
			text:
				"国内可用的兼容服务示例：SiliconFlow（https://api.siliconflow.cn/v1）、" +
				"本地 Kokoro-FastAPI / openedai-speech（注意服务端需允许跨域）。",
		});
	}

	private renderCustomEngine(containerEl: HTMLElement): void {
		const custom = this.plugin.settings.customTts;

		new Setting(containerEl)
			.setName("接口地址")
			.setDesc(
				"把文字拼进 URL 用 {text} 占位，例如 " +
					"https://service.example.com/tts?text={text}。" +
					"也可以填完整的 OpenAI 兼容 POST 地址（此时无需 {text}）。",
			)
			.addText((text) =>
				text
					.setPlaceholder("https://example.com/tts?text={text}")
					.setValue(custom.url)
					.onChange((value) => {
						custom.url = value.trim();
						this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("请求方式")
			.addDropdown((dropdown) =>
				dropdown
					.addOption("GET", "GET（文本拼进 URL）")
					.addOption("POST", "POST（JSON 请求体）")
					.setValue(custom.method)
					.onChange((value) => {
						custom.method = value as "GET" | "POST";
						this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("POST 文本字段名")
			.setDesc("POST 时请求体里放文本的字段名，如 text、input、content。留空则按 OpenAI 格式发送。")
			.addText((text) =>
				text
					.setPlaceholder("text（留空=OpenAI 格式）")
					.setValue(custom.bodyTextKey)
					.onChange((value) => {
						custom.bodyTextKey = value.trim();
						this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("附加参数")
			.setDesc("以 & 连接的 query 参数，如 voice=zh-CN&eng=1；或服务要求的其他固定参数。")
			.addText((text) =>
				text
					.setPlaceholder("voice=zh-CN")
					.setValue(custom.query)
					.onChange((value) => {
						custom.query = value.trim();
						this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("语速参数名")
			.setDesc("若服务支持语速，填它的参数名（如 speed、rate）。留空则不发送语速。")
			.addText((text) =>
				text
					.setPlaceholder("speed")
					.setValue(custom.rateParam)
					.onChange((value) => {
						custom.rateParam = value.trim();
						this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("音色参数名")
			.setDesc(
				"若服务支持音色，填它的参数名（如 voice、speaker）。" +
					"需要固定音色时直接在“附加参数”里写 voice=xxx 即可，这里通常留空。",
			)
			.addText((text) =>
				text
					.setPlaceholder("voice")
					.setValue(custom.voiceParam)
					.onChange((value) => {
						custom.voiceParam = value.trim();
						this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("请求头")
			.setDesc("每行一个，格式 名称: 值，例如：\nAuthorization: Bearer xxx")
			.addTextArea((text) =>
				text
					.setPlaceholder("Authorization: Bearer xxx")
					.setValue(custom.headers)
					.onChange((value) => {
						custom.headers = value;
						this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("音频格式")
			.setDesc("服务返回的格式；留空则用响应的 Content-Type。")
			.addText((text) =>
				text
					.setPlaceholder("mp3")
					.setValue(custom.format)
					.onChange((value) => {
						custom.format = value.trim();
						this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("测试接口")
			.setDesc("用一句测试语音验证当前自定义接口是否能返回音频。")
			.addButton((button) =>
				button.setButtonText("测试").onClick(async () => {
					button.setDisabled(true);
					button.setButtonText("测试中…");
					try {
						const message = await this.plugin.testCustomTts();
						new Notice(message, 8000);
					} catch (error) {
						const text = error instanceof Error ? error.message : String(error);
						new Notice(`测试失败：${text}`, 10000);
					} finally {
						button.setDisabled(false);
						button.setButtonText("测试");
					}
				}),
			);

		containerEl.createEl("p", {
			cls: "setting-item-description",
			text:
				"也可以直接把任何 OpenAI 兼容服务的 /audio/speech 完整地址填在“接口地址”，" +
				"POST 文本字段名留空即可（按 OpenAI 格式发送）。",
		});
	}
}
