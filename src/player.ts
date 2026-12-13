import { Notice, setIcon } from "obsidian";
import type TtsReaderPlugin from "./main";
import { chunkText } from "./text";
import { clamp, type SpeakHandle, type TtsEngine, type VoiceOptions } from "./engines/base";
import type { SavedPosition } from "./settings";

const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2];

export interface StartOptions {
	title: string;
	path?: string;
	resume?: boolean;
}

type PlayerState = "idle" | "playing" | "paused";

/** 悬浮播放条 + 播放调度。 */
export class Player {
	private engineInstance: TtsEngine | null = null;

	private bar: HTMLElement | null = null;
	private titleEl: HTMLElement | null = null;
	private sentenceEl: HTMLElement | null = null;
	private progressFill: HTMLElement | null = null;
	private playBtn: HTMLButtonElement | null = null;
	private speedBtn: HTMLButtonElement | null = null;

	private chunks: string[] = [];
	private index = 0;
	private state: PlayerState = "idle";
	private handle: SpeakHandle | null = null;
	private session: { title: string; path?: string } | null = null;
	private generation = 0;
	private loopGen: number | null = null;
	private saveTimer: number | null = null;

	constructor(private readonly plugin: TtsReaderPlugin) {}

	get engine(): TtsEngine {
		if (!this.engineInstance) this.engineInstance = this.plugin.createEngine();
		return this.engineInstance;
	}

	reloadEngine(): void {
		if (this.state !== "idle") this.stop();
		this.engineInstance?.dispose();
		this.engineInstance = null;
	}

	isActive(): boolean {
		return this.state !== "idle" || this.chunks.length > 0;
	}

	start(text: string, options: StartOptions): void {
		const engine = this.engine;
		if (!engine.isAvailable()) {
			new Notice("当前语音引擎不可用，请在 TTS Reader 设置中更换引擎。");
			return;
		}

		const settings = this.plugin.settings;
		const limit = settings.chunkChars > 0 ? settings.chunkChars : engine.maxChunkChars;
		const chunks = chunkText(text, limit);
		if (!chunks.length) {
			new Notice("没有可朗读的文字（可能全是代码、图片或已被过滤规则移除）。");
			return;
		}

		this.silence();
		this.chunks = chunks;
		this.session = { title: options.title, path: options.path };
		this.index = 0;

		if (options.resume && options.path) {
			const saved = this.plugin.getPosition(options.path);
			if (saved) {
				const found = findResumeIndex(chunks, saved);
				if (found > 0) {
					this.index = found;
					new Notice(`从上次位置继续朗读（${found + 1}/${chunks.length}）`);
				}
			}
		}

		this.buildBar();
		this.state = "playing";
		this.updateUI();
		void this.run(this.generation);
	}

	private async run(gen: number): Promise<void> {
		if (this.loopGen === gen) return;
		this.loopGen = gen;

		try {
			while (gen === this.generation) {
				if (this.state !== "playing") return;
				if (this.index >= this.chunks.length) {
					this.finish();
					return;
				}

				const text = this.chunks[this.index];
				this.updateUI();
				this.prefetchNext();

				const handle = this.engine.speak(text, this.voiceOptions());
				this.handle = handle;
				const result = await handle.promise;

				if (gen !== this.generation) return;
				this.handle = null;

				if (result === "ended") {
					this.index += 1;
					this.savePositionSoon();
					continue;
				}
				if (result === "error") {
					this.state = "idle";
					this.updateUI();
				}
				return;
			}
		} finally {
			if (this.loopGen === gen) this.loopGen = null;
		}
	}

	private finish(): void {
		this.state = "idle";
		if (this.session?.path) {
			this.plugin.setPosition(this.session.path, { index: 0, snippet: "", at: Date.now() });
		}
		this.index = this.chunks.length;
		this.updateUI();
	}

	private prefetchNext(): void {
		const next = this.chunks[this.index + 1];
		if (!next || !this.engine.preload) return;
		try {
			this.engine.preload(next, this.voiceOptions());
		} catch {
			/* 预取失败不影响播放 */
		}
	}

	togglePause(): void {
		if (this.state === "playing") {
			this.state = "paused";
			this.handle?.pause();
			this.savePositionNow();
			this.updateUI();
			return;
		}
		if (this.state === "paused") {
			this.state = "playing";
			if (this.handle) {
				this.handle.resume();
			}
			if (this.loopGen !== this.generation) {
				void this.run(this.generation);
			}
			this.updateUI();
			return;
		}
		if (this.chunks.length) {
			this.goto(this.index < this.chunks.length ? this.index : 0);
		}
	}

	next(): void {
		if (!this.chunks.length) return;
		if (this.state === "idle" && this.index >= this.chunks.length) {
			this.goto(0);
			return;
		}
		this.goto(this.index + 1);
	}

	prev(): void {
		if (!this.chunks.length) return;
		if (this.state === "idle" && this.index >= this.chunks.length) {
			this.goto(this.chunks.length - 1);
			return;
		}
		this.goto(this.index - 1);
	}

	cycleSpeed(): void {
		const current = this.plugin.settings.rate;
		let i = SPEEDS.findIndex((speed) => Math.abs(speed - current) < 0.001);
		if (i < 0) i = SPEEDS.length - 1;
		const next = SPEEDS[(i + 1) % SPEEDS.length];
		this.plugin.settings.rate = next;
		this.plugin.saveSettings();
		this.updateSpeedLabel();

		if (this.state !== "idle") {
			const wasPaused = this.state === "paused";
			this.goto(this.index);
			if (wasPaused) {
				this.state = "paused";
				this.handle?.pause();
				this.updateUI();
			}
		}
	}

	private goto(index: number): void {
		if (!this.chunks.length) return;
		const target = clamp(index, 0, this.chunks.length - 1);
		this.silence();
		this.index = target;
		this.state = "playing";
		this.updateUI();
		void this.run(this.generation);
	}

	preview(text = "你好，这是一段试听文本，用来检查当前的语音设置是否正常。"): void {
		const engine = this.engine;
		if (!engine.isAvailable()) {
			new Notice("当前语音引擎不可用，请更换引擎。");
			return;
		}
		this.stop();
		const handle = engine.speak(text, this.voiceOptions());
		this.handle = handle;
		void handle.promise.finally(() => {
			if (this.handle === handle) this.handle = null;
		});
	}

	stop(): void {
		if (this.session?.path) this.savePositionNow();
		this.silence();
		this.state = "idle";
		this.chunks = [];
		this.index = 0;
		this.session = null;
		if (this.saveTimer !== null) {
			window.clearTimeout(this.saveTimer);
			this.saveTimer = null;
		}
		this.destroyBar();
	}

	destroy(): void {
		this.stop();
		this.engineInstance?.dispose();
		this.engineInstance = null;
	}

	updateSpeedLabel(): void {
		if (this.speedBtn) this.speedBtn.textContent = `${this.plugin.settings.rate}x`;
	}

	// ---------- 内部 ----------

	private silence(): void {
		this.generation += 1;
		const handle = this.handle;
		this.handle = null;
		if (handle) {
			try {
				handle.stop();
			} catch {
				/* ignore */
			}
		}
	}

	private voiceOptions(): VoiceOptions {
		const settings = this.plugin.settings;
		return {
			lang: settings.lang || "zh-CN",
			rate: settings.rate,
			pitch: settings.pitch,
			volume: settings.volume,
			voiceURI: settings.voiceURI,
		};
	}

	private savePositionSoon(): void {
		if (!this.session?.path) return;
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		this.saveTimer = window.setTimeout(() => {
			this.saveTimer = null;
			this.savePositionNow();
		}, 800);
	}

	private savePositionNow(): void {
		if (!this.session?.path) return;
		const index = Math.min(this.index, Math.max(0, this.chunks.length - 1));
		const snippet = this.chunks.length ? (this.chunks[index] ?? "").slice(0, 30) : "";
		this.plugin.setPosition(this.session.path, {
			index: this.chunks.length ? index : 0,
			snippet,
			at: Date.now(),
		});
	}

	private buildBar(): void {
		this.destroyBar();

		const bar = document.createElement("div");
		bar.className = "tts-bar";
		bar.addEventListener("click", (event) => event.stopPropagation());

		const progress = document.createElement("div");
		progress.className = "tts-progress";
		const fill = document.createElement("div");
		fill.className = "tts-progress-fill";
		progress.appendChild(fill);

		const head = document.createElement("div");
		head.className = "tts-head";
		const title = document.createElement("div");
		title.className = "tts-title";
		const close = makeButton("x", "关闭", () => this.stop());
		close.classList.add("tts-close");
		head.append(title, close);

		const sentence = document.createElement("div");
		sentence.className = "tts-sentence";

		const controls = document.createElement("div");
		controls.className = "tts-controls";

		const prev = makeButton("skip-back", "上一段", () => this.prev());
		const play = makeButton("play", "播放 / 暂停", () => this.togglePause());
		play.classList.add("tts-main-btn");
		const next = makeButton("skip-forward", "下一段", () => this.next());

		const spacer = document.createElement("div");
		spacer.className = "tts-spacer";

		const speed = document.createElement("button");
		speed.className = "tts-icon-btn tts-speed-btn";
		speed.setAttribute("aria-label", "切换语速");
		speed.title = "切换语速";
		speed.textContent = `${this.plugin.settings.rate}x`;
		speed.addEventListener("click", (event) => {
			event.preventDefault();
			event.stopPropagation();
			this.cycleSpeed();
		});

		const stop = makeButton("square", "停止", () => this.stop());

		controls.append(prev, play, next, spacer, speed, stop);
		bar.append(progress, head, sentence, controls);
		document.body.appendChild(bar);

		this.bar = bar;
		this.titleEl = title;
		this.sentenceEl = sentence;
		this.progressFill = fill;
		this.playBtn = play;
		this.speedBtn = speed;
	}

	private destroyBar(): void {
		if (this.bar) this.bar.remove();
		this.bar = null;
		this.titleEl = null;
		this.sentenceEl = null;
		this.progressFill = null;
		this.playBtn = null;
		this.speedBtn = null;
	}

	private updateUI(): void {
		if (!this.bar) return;
		const total = this.chunks.length;
		const playing = this.state === "playing";

		if (this.playBtn) setIcon(this.playBtn, playing ? "pause" : "play");

		if (this.titleEl) {
			const count = total ? `${Math.min(this.index + 1, total)}/${total}` : "";
			this.titleEl.textContent = this.session
				? `${this.session.title}${count ? ` · ${count}` : ""}`
				: "";
		}

		if (this.sentenceEl) {
			if (!total) this.sentenceEl.textContent = "";
			else if (this.index >= total) this.sentenceEl.textContent = "朗读完成";
			else this.sentenceEl.textContent = this.chunks[this.index] ?? "";
		}

		if (this.progressFill) {
			const percent = total ? Math.min(100, (this.index / total) * 100) : 0;
			this.progressFill.style.width = `${percent}%`;
		}
	}
}

function makeButton(icon: string, label: string, onClick: () => void): HTMLButtonElement {
	const button = document.createElement("button");
	button.className = "tts-icon-btn";
	button.setAttribute("aria-label", label);
	button.title = label;
	setIcon(button, icon);
	button.addEventListener("click", (event) => {
		event.preventDefault();
		event.stopPropagation();
		onClick();
	});
	return button;
}

function findResumeIndex(chunks: string[], saved: SavedPosition): number {
	const length = chunks.length;
	if (!length) return 0;
	const snippet = (saved.snippet || "").trim();
	const around = Math.max(0, Math.min(saved.index, length - 1));

	if (!snippet) return around;

	for (let distance = 0; distance <= 15; distance += 1) {
		for (const candidate of [around - distance, around + distance]) {
			if (candidate < 0 || candidate >= length) continue;
			if (chunks[candidate].trim().startsWith(snippet)) return candidate;
		}
	}

	const anywhere = chunks.findIndex((chunk) => chunk.includes(snippet));
	return anywhere >= 0 ? anywhere : 0;
}
