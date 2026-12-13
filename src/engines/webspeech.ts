import { Notice } from "obsidian";
import {
	clamp,
	createCore,
	type SpeakHandle,
	type TtsEngine,
	type VoiceOptions,
} from "./base";

/**
 * 基于浏览器 Web Speech API 的系统语音。
 * 桌面端一般可用；部分 Android WebView 没有实现 TTS，
 * 这时会给出提示，建议改用“在线语音”或“OpenAI 接口”。
 */
export class WebSpeechEngine implements TtsEngine {
	readonly id = "system";
	readonly maxChunkChars = 180;

	private current: SpeechSynthesisUtterance | null = null;
	private lastCancel = 0;

	isAvailable(): boolean {
		return typeof window !== "undefined" && "speechSynthesis" in window;
	}

	speak(text: string, opts: VoiceOptions): SpeakHandle {
		const core = createCore();
		const synth = window.speechSynthesis;

		if (!synth) {
			new Notice("当前环境不支持系统语音（speechSynthesis 不可用）。");
			core.settle("error");
			return emptyHandle(core.promise);
		}

		const utterance = new SpeechSynthesisUtterance(text);
		utterance.lang = opts.lang || "zh-CN";
		utterance.rate = clamp(opts.rate, 0.5, 2);
		utterance.pitch = clamp(opts.pitch, 0.5, 2);
		utterance.volume = clamp(opts.volume, 0, 1);

		const voice = pickVoice(synth.getVoices(), opts);
		if (voice) utterance.voice = voice;

		let started = false;
		let watchdog: number | null = null;

		const clearWatchdog = () => {
			if (watchdog !== null) {
				window.clearTimeout(watchdog);
				watchdog = null;
			}
		};

		const finish = (result: "ended" | "stopped" | "error") => {
			clearWatchdog();
			if (this.current === utterance) this.current = null;
			core.settle(result);
		};

		utterance.onstart = () => {
			started = true;
			clearWatchdog();
		};

		utterance.onend = () => finish("ended");

		utterance.onerror = (event) => {
			const reason = (event as SpeechSynthesisErrorEvent).error;
			if (reason === "interrupted" || reason === "canceled") {
				finish("stopped");
				return;
			}
			finish("error");
			const hint =
				reason === "language-unavailable" || reason === "voice-unavailable"
					? "当前系统没有可用的该语言语音，请安装系统 TTS 语音包，或改用在线语音引擎。"
					: "系统语音播放失败，Android 上建议改用“在线语音”或“OpenAI 兼容接口”引擎。";
			new Notice(`系统语音出错（${reason ?? "unknown"}）。${hint}`);
		};

		const start = () => {
			if (core.settled) return;
			this.current = utterance;
			try {
				synth.speak(utterance);
			} catch (error) {
				finish("error");
				new Notice(`系统语音启动失败：${String(error)}`);
				return;
			}
			// 有些 WebView 里 speak() 静默失败，onend/onerror 都不触发
			watchdog = window.setTimeout(() => {
				if (core.settled) return;
				if (!started && !synth.speaking && !synth.pending) {
					synth.cancel();
					finish("error");
					new Notice(
						"系统语音没有响应。Android 的 WebView 通常不支持 speechSynthesis，请在插件设置中改用“在线语音”或“OpenAI 兼容接口”。",
					);
				}
			}, 15000);
		};

		// Chrome 在 cancel() 之后立刻 speak() 可能被忽略，稍等一下
		const wait = Math.max(0, 120 - (Date.now() - this.lastCancel));
		if (wait > 0) {
			window.setTimeout(start, wait);
		} else {
			start();
		}

		return {
			promise: core.promise,
			pause: () => synth.pause(),
			resume: () => synth.resume(),
			stop: () => {
				this.lastCancel = Date.now();
				synth.cancel();
				finish("stopped");
			},
		};
	}

	dispose(): void {
		if (typeof window !== "undefined" && "speechSynthesis" in window) {
			window.speechSynthesis.cancel();
		}
		this.current = null;
	}
}

function pickVoice(
	voices: SpeechSynthesisVoice[],
	opts: VoiceOptions,
): SpeechSynthesisVoice | undefined {
	if (!voices.length) return undefined;
	if (opts.voiceURI) {
		const exact = voices.find((voice) => voice.voiceURI === opts.voiceURI);
		if (exact) return exact;
	}
	const lang = (opts.lang || "zh-CN").toLowerCase().replace("_", "-");
	const prefix = lang.slice(0, 2);
	return (
		voices.find((voice) => voice.lang.toLowerCase().replace("_", "-") === lang) ??
		voices.find((voice) =>
			voice.lang.toLowerCase().replace("_", "-").startsWith(prefix),
		) ??
		undefined
	);
}

function emptyHandle(promise: Promise<"ended" | "stopped" | "error">): SpeakHandle {
	return {
		promise,
		pause: () => undefined,
		resume: () => undefined,
		stop: () => undefined,
	};
}
