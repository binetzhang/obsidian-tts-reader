export interface VoiceOptions {
	lang: string;
	rate: number;
	pitch: number;
	volume: number;
	voiceURI: string;
}

export type SpeakResult = "ended" | "stopped" | "error";

export interface SpeakHandle {
	promise: Promise<SpeakResult>;
	pause(): void;
	resume(): void;
	stop(): void;
}

export interface TtsEngine {
	readonly id: string;
	/** 该引擎建议的单段最大字数（用于切分） */
	readonly maxChunkChars: number;
	isAvailable(): boolean;
	speak(text: string, opts: VoiceOptions): SpeakHandle;
	/** 预取下一段（可选），用于减少停顿 */
	preload?(text: string, opts: VoiceOptions): void;
	dispose(): void;
}

export interface HandleCore {
	promise: Promise<SpeakResult>;
	settled: boolean;
	settle(result: SpeakResult): void;
}

/** 保证 promise 只结算一次。 */
export function createCore(): HandleCore {
	let resolveFn: ((result: SpeakResult) => void) | null = null;
	const promise = new Promise<SpeakResult>((resolve) => {
		resolveFn = resolve;
	});
	const core: HandleCore = {
		promise,
		settled: false,
		settle(result: SpeakResult) {
			if (core.settled) return;
			core.settled = true;
			resolveFn?.(result);
		},
	};
	return core;
}

export function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

export function errorMessage(error: unknown): string {
	if (error instanceof Error) return error.message;
	if (typeof error === "string") return error;
	try {
		return JSON.stringify(error);
	} catch {
		return String(error);
	}
}
