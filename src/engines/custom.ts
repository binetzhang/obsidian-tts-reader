import { Notice, requestUrl } from "obsidian";
import { clamp, createCore, errorMessage, type SpeakHandle, type TtsEngine, type VoiceOptions } from "./base";

export interface CustomTtsConfig {
	/** 完整请求地址。支持 {text} 占位符（会被替换为当前段落文本）。 */
	url: string;
	/** 请求方式：GET（文本拼进 URL 或 query）或 POST（JSON 请求体）。 */
	method: "GET" | "POST";
	/** 附加查询参数，例如 voice=xxx。POST 时也可放这里由服务端读。 */
	query: string;
	/** POST 请求体 JSON 里的字段名，文本放这里。留空则不发送 body。 */
	bodyTextKey: string;
	/** 请求头，多行或分号分隔。 */
	headers: string;
	/** 服务返回音频的 Content-Type；留空则用请求返回的类型。 */
	format: string;
	/** 若服务支持语速参数，填它的字段名（如 speed、rate）。 */
	rateParam: string;
	/** 若服务支持音色参数，填它的字段名。 */
	voiceParam: string;
}

/**
 * 通用自定义 HTTP 语音接口。
 *
 * 用它可以把插件接到任意一个能返回音频的服务：
 * - OpenAI 兼容 POST：url 填完整 /audio/speech 地址，bodyTextKey 留空时按 OpenAI 格式。
 * - 简单 GET：文本拼进 URL 的 {text}，例如
 *     https://service.example.com/tts?text={text}&voice=zh-CN
 *
 * 走 Obsidian requestUrl，安卓上不受 CORS 限制。
 */
export class CustomTtsEngine implements TtsEngine {
	readonly id = "custom";
	readonly maxChunkChars = 400;

	private audio: HTMLAudioElement | null = null;
	private objectUrl: string | null = null;
	private readonly cache = new Map<string, Blob>();
	private readonly pending = new Map<string, Promise<Blob>>();

	constructor(
		private readonly getConfig: () => CustomTtsConfig,
		private readonly voiceOptions: () => VoiceOptions,
	) {}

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
				blob = await this.getBlob(text, opts);
			} catch (error) {
				if (core.settled) return;
				core.settle("error");
				new Notice(`自定义语音接口失败：${errorMessage(error)}`);
				return;
			}
			if (core.settled) return;

			objectUrl = URL.createObjectURL(blob);
			this.objectUrl = objectUrl;
			audio.src = objectUrl;
			audio.volume = clamp(opts.volume, 0, 1);
			audio.playbackRate = clamp(opts.rate, 0.5, 2);
			audio.onended = () => {
				core.settle("ended");
				cleanup();
			};
			audio.onerror = () => {
				if (core.settled) return;
				core.settle("error");
				new Notice("自定义语音接口返回的音频无法播放，请检查格式。");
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
		void this.getBlob(text, opts).catch(() => undefined);
	}

	async test(): Promise<string> {
		const blob = await this.getBlob("你好，这是一段接口测试语音。", this.voiceOptions());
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

	private async getBlob(text: string, opts: VoiceOptions): Promise<Blob> {
		const config = this.getConfig();
		const key = this.cacheKey(text, config, opts);
		const cached = this.cache.get(key);
		if (cached) return cached;
		const existing = this.pending.get(key);
		if (existing) return existing;

		const task = this.request(text, config, opts);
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

	private cacheKey(text: string, config: CustomTtsConfig, opts: VoiceOptions): string {
		return `${config.url}|${config.method}|${config.query}|${config.bodyTextKey}|${config.rateParam}|${config.voiceParam}|${opts.rate}|${text}`;
	}

	private async request(
		text: string,
		config: CustomTtsConfig,
		opts: VoiceOptions,
	): Promise<Blob> {
		if (!config.url || !config.url.trim()) {
			throw new Error("请在设置中填写自定义接口地址");
		}

		const headers = parseHeaders(config.headers);

		if (config.method === "GET") {
			let url = config.url.trim();
			if (url.includes("{text}")) {
				url = url.split("{text}").join(encodeURIComponent(text));
			}
			const query = appendQuery(url, buildQuery(config, text, opts));
			const response = await requestUrl({
				url: query,
				method: "GET",
				headers,
				throw: false,
			});
			return this.toBlob(response, config.format);
		}

		// POST
		let body: string | undefined;
		let endpoint = config.url.trim();
		if (config.bodyTextKey) {
			const obj: Record<string, string> = {};
			obj[config.bodyTextKey] = text;
			if (config.voiceParam && opts.voiceURI) obj[config.voiceParam] = opts.voiceURI;
			if (config.rateParam) obj[config.rateParam] = String(opts.rate);
			body = JSON.stringify(obj);
		} else {
			// 无 bodyTextKey：按 OpenAI 兼容 POST
			if (!/\/audio\/speech$/i.test(endpoint)) {
				endpoint = endpoint.replace(/\/+$/, "") + "/audio/speech";
			}
			body = JSON.stringify({
				model: "tts-1",
				input: text,
				voice: config.voiceParam ? config.voiceParam : "alloy",
				response_format: config.format || "mp3",
				speed: opts.rate,
			});
		}

		const query = appendQuery(endpoint, buildQuery(config, text, opts));
		const response = await requestUrl({
			url: query,
			method: "POST",
			headers: { "Content-Type": "application/json", ...headers },
			body,
			throw: false,
		});
		return this.toBlob(response, config.format);
	}

	private toBlob(response: {
		status: number;
		headers: Record<string, string>;
		arrayBuffer: ArrayBuffer;
		text?: string;
	}, format?: string): Blob {
		if (response.status < 200 || response.status >= 300) {
			const detail = response.text ?? "";
			throw new Error(`HTTP ${response.status}${detail ? `：${detail.slice(0, 300)}` : ""}`);
		}
		const buffer = response.arrayBuffer;
		if (!buffer || !buffer.byteLength) throw new Error("接口返回了空音频");

		let type = format;
		if (!type) {
			for (const key of Object.keys(response.headers)) {
				if (key.toLowerCase() === "content-type") {
					type = response.headers[key];
					break;
				}
			}
		}
		if (!type || !type.includes("/")) type = "audio/mpeg";
		return new Blob([buffer], { type });
	}

	private trimCache(): void {
		while (this.cache.size > 32) {
			const first = this.cache.keys().next().value;
			if (first === undefined) break;
			this.cache.delete(first);
		}
	}
}

function buildQuery(config: CustomTtsConfig, text: string, opts: VoiceOptions): string {
	const parts: string[] = [];
	if (config.query) {
		for (const part of config.query.split("&")) {
			if (part.trim()) parts.push(part.trim());
		}
	}
	if (config.rateParam && config.method === "GET") {
		parts.push(`${encodeURIComponent(config.rateParam)}=${encodeURIComponent(String(opts.rate))}`);
	}
	if (config.voiceParam && config.method === "GET" && opts.voiceURI) {
		parts.push(`${encodeURIComponent(config.voiceParam)}=${encodeURIComponent(opts.voiceURI)}`);
	}
	return parts.join("&");
}

function appendQuery(url: string, query: string): string {
	if (!query) return url;
	return url + (url.includes("?") ? "&" : "?") + query;
}

function parseHeaders(value?: string): Record<string, string> {
	if (!value) return {};
	const result: Record<string, string> = {};
	for (const line of value.split(/[\n;]/)) {
		const idx = line.indexOf(":");
		if (idx <= 0) continue;
		const key = line.slice(0, idx).trim();
		const val = line.slice(idx + 1).trim();
		if (key) result[key] = val;
	}
	return result;
}
