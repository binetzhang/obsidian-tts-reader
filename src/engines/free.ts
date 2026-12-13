import { Notice, requestUrl } from "obsidian";
import { clamp, createCore, type SpeakHandle, type TtsEngine, type VoiceOptions } from "./base";
import { hasCJK } from "../text";

export type FreeProvider = "baidu" | "youdao";

interface AudioRequest {
	url: string;
	referer: string;
	userAgent: string;
}

const UA =
	"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

/**
 * 免密钥在线语音。
 *
 * 用 Obsidian 的 requestUrl 发请求（原生实现，安卓上不受 CORS 限制，
 * 也能自定义 Referer——这些公开接口会检查 Referer），拿到 mp3 后再用
 * blob URL 播放。比直接把外链塞给 <audio> 可靠得多。
 *
 * 注意：第三方公开接口可能限流或失效，仅供个人自用。
 */
export class FreeTtsEngine implements TtsEngine {
	readonly id = "free";
	readonly maxChunkChars = 140;

	private audio: HTMLAudioElement | null = null;
	private objectUrl: string | null = null;
	private readonly cache = new Map<string, Blob>();
	private readonly pending = new Map<string, Promise<Blob>>();

	constructor(private readonly getProvider: () => FreeProvider) {}

	isAvailable(): boolean {
		return typeof window !== "undefined" && typeof Audio !== "undefined";
	}

	private buildRequest(text: string): AudioRequest {
		const provider = this.getProvider();
		const lang = hasCJK(text) ? "zh" : "en";

		if (provider === "youdao") {
			return {
				url: `https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(text)}&le=${lang}`,
				referer: "https://dict.youdao.com/",
				userAgent: UA,
			};
		}

		return {
			url: `https://fanyi.baidu.com/gettts?lan=${lang}&spd=5&source=web&text=${encodeURIComponent(text)}`,
			referer: "https://fanyi.baidu.com/",
			userAgent: UA,
		};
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
							: `音频播放失败：${String(error)}`,
					);
				});
			}
		};

		void (async () => {
			let blob: Blob;
			try {
				blob = await this.getBlob(text);
			} catch (error) {
				if (core.settled) return;
				core.settle("error");
				const text = error instanceof Error ? error.message : String(error);
				new Notice(`在线语音合成失败：${text}`);
				return;
			}

			if (core.settled) return;

			objectUrl = URL.createObjectURL(blob);
			this.objectUrl = objectUrl;
			audio.src = objectUrl;
			audio.volume = clamp(opts.volume, 0, 1);
			audio.playbackRate = clamp(opts.rate, 0.5, 3);
			audio.onended = () => {
				core.settle("ended");
				cleanup();
			};
			audio.onerror = () => {
				if (core.settled) return;
				core.settle("error");
				new Notice(`在线语音播放失败：${describeMediaError(audio)}`);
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
		void this.getBlob(text).catch(() => undefined);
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

	private async getBlob(text: string): Promise<Blob> {
		const request = this.buildRequest(text);
		const key = request.url;

		const cached = this.cache.get(key);
		if (cached) return cached;

		const existing = this.pending.get(key);
		if (existing) return existing;

		const task = this.requestAudio(request);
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

	private async requestAudio(request: AudioRequest): Promise<Blob> {
		const response = await requestUrl({
			url: request.url,
			method: "GET",
			headers: {
				Referer: request.referer,
				"User-Agent": request.userAgent,
			},
			throw: false,
		});

		const type = (response.headers["content-type"] || response.headers["Content-Type"] || "").toLowerCase();

		if (response.status < 200 || response.status >= 300) {
			throw new Error(`HTTP ${response.status}（接口可能限流，请稍后再试）`);
		}
		if (!type.includes("audio")) {
			throw new Error(`接口返回了非音频内容（${type || "unknown"}），可能被限流`);
		}

		const buffer = response.arrayBuffer;
		if (!buffer || buffer.byteLength < 500) {
			throw new Error("接口返回了空音频");
		}

		return new Blob([buffer], { type: type.includes("mpeg") ? "audio/mpeg" : type });
	}

	private trimCache(): void {
		while (this.cache.size > 24) {
			const first = this.cache.keys().next().value;
			if (first === undefined) break;
			this.cache.delete(first);
		}
	}
}

function describeMediaError(audio: HTMLAudioElement): string {
	const error = audio.error;
	if (!error) return "未知错误";
	switch (error.code) {
		case 1:
			return "播放被中止";
		case 2:
			return "网络错误";
		case 3:
			return "音频解码失败";
		case 4:
			return "链接不可用或格式不支持";
		default:
			return "未知错误";
	}
}
