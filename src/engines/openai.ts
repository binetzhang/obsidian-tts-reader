import { Notice, requestUrl } from "obsidian";
import { clamp, createCore, errorMessage, type SpeakHandle, type TtsEngine, type VoiceOptions } from "./base";

export interface OpenAiConfig {
	baseUrl: string;
	apiKey: string;
	model: string;
	voice: string;
	format: string;
	speed: number;
}

/**
 * OpenAI 兼容的 /audio/speech 接口。
 * 适用于 OpenAI、SiliconFlow、本地 Kokoro-FastAPI / openedai-speech 等。
 *
 * 使用 Obsidian 的 requestUrl，安卓上不会被 CORS 拦截。
 */
export class OpenAiTtsEngine implements TtsEngine {
	readonly id = "openai";
	readonly maxChunkChars = 900;

	private readonly cache = new Map<string, Blob>();
	private readonly pending = new Map<string, Promise<Blob>>();
	private audio: HTMLAudioElement | null = null;
	private objectUrl: string | null = null;

	constructor(private readonly getConfig: () => OpenAiConfig) {}

	isAvailable(): boolean {
		return typeof window !== "undefined" && typeof Audio !== "undefined";
	}

	speak(text: string, opts: VoiceOptions): SpeakHandle {
		const core = createCore();
		const audio = new Audio();
		this.audio = audio;

		let objectUrl: string | null = null;
		let paused = false;

		const cleanup = () => {
			audio.onended = null;
			audio.onerror = null;
			audio.pause();
			audio.removeAttribute("src");
			if (objectUrl) {
				URL.revokeObjectURL(objectUrl);
				if (this.objectUrl === objectUrl) this.objectUrl = null;
				objectUrl = null;
			}
			if (this.audio === audio) this.audio = null;
		};

		const startPlayback = () => {
			if (paused || core.settled) return;
			const promise = audio.play();
			if (promise && typeof promise.catch === "function") {
				promise.catch((error: unknown) => {
					if (core.settled) return;
					core.settle("error");
					const name = error instanceof Error ? error.name : "";
					new Notice(
						name === "NotAllowedError"
							? "浏览器拦截了自动播放，请再点一次播放按钮。"
							: `音频播放失败：${errorMessage(error)}`,
					);
				});
			}
		};

		void (async () => {
			let blob: Blob;
			try {
				blob = await this.getAudio(text, opts);
			} catch (error) {
				if (core.settled) return;
				core.settle("error");
				new Notice(`语音合成失败：${errorMessage(error)}`);
				return;
			}

			if (core.settled) return;

			objectUrl = URL.createObjectURL(blob);
			this.objectUrl = objectUrl;
			audio.src = objectUrl;
			audio.volume = clamp(opts.volume, 0, 1);
			// 语速已在请求里生效，这里不再二次加速
			audio.onended = () => {
				core.settle("ended");
				cleanup();
			};
			audio.onerror = () => {
				if (core.settled) return;
				core.settle("error");
				new Notice("音频播放失败，请检查返回格式是否与设置一致（mp3/wav/opus 等）。");
			};

			startPlayback();
		})();

		return {
			promise: core.promise,
			pause: () => {
				paused = true;
				audio.pause();
			},
			resume: () => {
				paused = false;
				const promise = audio.play();
				if (promise && typeof promise.catch === "function") promise.catch(() => undefined);
			},
			stop: () => {
				core.settle("stopped");
				cleanup();
			},
		};
	}

	preload(text: string, opts: VoiceOptions): void {
		void this.getAudio(text, opts).catch(() => undefined);
	}

	/** 用于设置页“测试接口”按钮 */
	async test(): Promise<string> {
		const blob = await this.getAudio("你好，这是一段接口测试语音。", {
			lang: "zh-CN",
			rate: this.getConfig().speed,
			pitch: 1,
			volume: 1,
			voiceURI: "",
		});
		return `接口正常：${blob.type || "audio"}，共 ${blob.size} 字节`;
	}

	dispose(): void {
		if (this.audio) {
			this.audio.pause();
			this.audio.removeAttribute("src");
			this.audio = null;
		}
		if (this.objectUrl) {
			URL.revokeObjectURL(this.objectUrl);
			this.objectUrl = null;
		}
		this.cache.clear();
		this.pending.clear();
	}

	private async getAudio(text: string, opts: VoiceOptions): Promise<Blob> {
		const config = this.getConfig();
		const speed = clamp(opts.rate || config.speed || 1, 0.5, 2);
		const key = this.cacheKey(text, config, speed);

		const cached = this.cache.get(key);
		if (cached) return cached;

		const existing = this.pending.get(key);
		if (existing) return existing;

		const task = this.request(text, config, speed);
		this.pending.set(key, task);
		task
			.then((blob) => {
				this.cache.set(key, blob);
				this.trimCache();
			})
			.catch(() => undefined)
			.finally(() => this.pending.delete(key));
		return task;
	}

	private cacheKey(text: string, config: OpenAiConfig, speed: number): string {
		return `${config.baseUrl}|${config.model}|${config.voice}|${config.format}|${speed}|${text}`;
	}

	private async request(text: string, config: OpenAiConfig, speed: number): Promise<Blob> {
		const endpoint = resolveEndpoint(config.baseUrl);
		const headers: Record<string, string> = {
			"Content-Type": "application/json",
		};
		if (config.apiKey.trim()) {
			headers["Authorization"] = `Bearer ${config.apiKey.trim()}`;
		}

		const response = await requestUrl({
			url: endpoint,
			method: "POST",
			headers,
			body: JSON.stringify({
				model: config.model || "tts-1",
				input: text,
				voice: config.voice || "alloy",
				response_format: config.format || "mp3",
				speed,
			}),
			throw: false,
		});

		if (response.status < 200 || response.status >= 300) {
			const detail = safeText(response);
			throw new Error(
				`HTTP ${response.status}${detail ? `：${detail.slice(0, 300)}` : ""}`,
			);
		}

		const buffer = response.arrayBuffer;
		if (!buffer || !buffer.byteLength) throw new Error("接口返回了空音频");

		const type = getHeader(response.headers, "content-type");
		return new Blob([buffer], { type: type || mimeFor(config.format) });
	}

	private trimCache(): void {
		while (this.cache.size > 40) {
			const firstKey = this.cache.keys().next().value;
			if (firstKey === undefined) break;
			this.cache.delete(firstKey);
		}
	}
}

function getHeader(headers: Record<string, string>, name: string): string {
	const lower = name.toLowerCase();
	for (const key of Object.keys(headers)) {
		if (key.toLowerCase() === lower) return headers[key];
	}
	return "";
}

function safeText(response: { text?: string }): string {
	try {
		return response.text ?? "";
	} catch {
		return "";
	}
}

function resolveEndpoint(baseUrl: string): string {
	const base = (baseUrl || "https://api.openai.com/v1").trim().replace(/\/+$/, "");
	if (/\/audio\/speech$/i.test(base)) return base;
	return `${base}/audio/speech`;
}

function mimeFor(format: string): string {
	switch ((format || "mp3").toLowerCase()) {
		case "wav":
			return "audio/wav";
		case "opus":
			return "audio/ogg";
		case "aac":
			return "audio/aac";
		case "flac":
			return "audio/flac";
		default:
			return "audio/mpeg";
	}
}
