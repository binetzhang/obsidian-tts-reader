/*
 * Markdown 清洗与分段。
 *
 * 目标：把一篇笔记变成“适合朗读的短句列表”。
 * - 去掉 frontmatter、代码块、图片、链接语法、标签、块引用符号等
 * - 保留正文与标题（可选）
 * - 按中文/英文标点切句，再合并成不超过 maxChars 的段落
 */

export interface CleanOptions {
	skipFrontmatter: boolean;
	skipCodeBlocks: boolean;
	skipMath: boolean;
	skipUrls: boolean;
	readHeadings: boolean;
}

const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;
const CJK_PUNCT_RE = /[\u3000-\u303f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65\u2018-\u201f\u2026\u2014]/;

/** 删除内联元素时留下的占位符，最后再根据两侧字符决定是否补空格。 */
const MARK = "\u0001";

function isCJKOrPunct(char: string): boolean {
	return CJK_RE.test(char) || CJK_PUNCT_RE.test(char);
}

export function hasCJK(text: string): boolean {
	return CJK_RE.test(text);
}

/** 判断两个字符串拼接时是否需要空格（中文与中文标点之间不要空格）。 */
export function needsSpace(left: string, right: string): boolean {
	const a = left.slice(-1);
	const b = right.slice(0, 1);
	if (!a || !b) return false;
	return !(isCJKOrPunct(a) && isCJKOrPunct(b));
}

export function markdownToPlainText(md: string, opts: CleanOptions): string {
	let text = md.replace(/\r\n?/g, "\n");

	if (opts.skipFrontmatter) {
		text = text.replace(/^---[ \t]*\n[\s\S]*?\n---[ \t]*(?:\n|$)/, "");
	}

	// Obsidian 注释与 HTML 注释
	text = text.replace(/%%[\s\S]*?%%/g, MARK);
	text = text.replace(/<!--[\s\S]*?-->/g, MARK);

	// 代码块
	if (opts.skipCodeBlocks) {
		text = text.replace(/^([ \t]{0,3})(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1\2[ \t]*$/gm, "\n");
		// 未闭合的代码块：一直吞到文末
		text = text.replace(/^([ \t]{0,3})(`{3,}|~{3,})[^\n]*\n[\s\S]*$/gm, "\n");
	} else {
		text = text.replace(/^([ \t]{0,3})(`{3,}|~{3,})[^\n]*$/gm, "");
	}
	// 行内代码保留内容
	text = text.replace(/`([^`\n]*)`/g, "$1");

	// 数学公式
	if (opts.skipMath) {
		text = text.replace(/\$\$[\s\S]*?\$\$/g, MARK);
		text = text.replace(/(^|[^\\$])\$[^$\n]{1,200}\$/g, `$1${MARK}`);
	} else {
		text = text.replace(/\$\$([\s\S]*?)\$\$/g, " $1 ");
		text = text.replace(/(^|[^\\$])\$([^$\n]{1,200})\$/g, "$1 $2 ");
	}

	// 图片 / 嵌入
	text = text.replace(/!\[\[[^\]]*\]\]/g, MARK);
	text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, MARK);

	// 双链：保留别名，否则保留文件名
	text = text.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2");
	text = text.replace(/\[\[([^\]|#]+)(?:#[^\]|]*)?\]\]/g, (_m, target: string) => {
		const parts = String(target).split("/");
		return parts[parts.length - 1].replace(/\.md$/i, "");
	});

	// 普通链接：保留文字
	text = text.replace(/\[([^\]]*)\]\((?:[^()]|\([^)]*\))*\)/g, (_m, label: string) => label || MARK);
	text = text.replace(/\[([^\]]*)\]\[[^\]]*\]/g, "$1");
	text = text.replace(/^[ \t]*\[[^\]]+\]:[ \t]*\S+.*$/gm, "");

	if (opts.skipUrls) {
		text = text.replace(/https?:\/\/[^\s<>()\[\]{}，。；、！？]+/g, MARK);
	}
	text = text.replace(/<(https?:\/\/[^>]+)>/g, MARK);

	// 标题
	text = text.replace(
		/^[ \t]{0,3}(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/gm,
		(_m, _hashes: string, title: string) => (opts.readHeadings ? `\n${title}\n` : "\n"),
	);

	// 引用 / callout
	text = text.replace(/^[ \t]*(?:>[ \t]?)+/gm, "");
	text = text.replace(/^[ \t]*\[![^\]]+\][+-]?[ \t]*(.*)$/gm, (_m, title: string) => {
		const content = String(title).trim();
		return content ? `\n${content}\n` : "\n";
	});

	// 列表符号与任务框：每一项单独成段，避免多项粘连
	text = text.replace(/^[ \t]*(?:[-*+]|\d{1,3}[.)])[ \t]+(.*)$/gm, (_m, body: string) => {
		const content = String(body).replace(/^\[[ xX]\][ \t]*/, "").trim();
		return content ? `\n${content}\n` : "\n";
	});

	// 表格
	text = text.replace(/^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)+\|?[ \t]*$/gm, "");
	text = text.replace(/^[ \t]*\|(.*)\|[ \t]*$/gm, (_m, row: string) =>
		String(row)
			.split("|")
			.map((cell) => cell.trim())
			.filter((cell) => cell.length > 0)
			.join("，"),
	);

	// Dataview 行内字段：key:: value -> value
	text = text.replace(/^[ \t]*[A-Za-z\u4e00-\u9fff][A-Za-z0-9_\- \u4e00-\u9fff]{0,40}::[ \t]*/gm, "");

	// 脚注
	text = text.replace(/\[\^[^\]]*\]/g, MARK);
	text = text.replace(/^[ \t]*\[\^[^\]]*\]:.*$/gm, "");

	// 标签（#tag）
	text = text.replace(/(^|[\s(（【])#[\w\u4e00-\u9fff/-]+/g, `$1${MARK}`);

	// 块 ID
	text = text.replace(/[ \t]*\^[A-Za-z0-9-]{2,}[ \t]*$/gm, "");

	// 分隔线
	text = text.replace(/^[ \t]*(?:-[ \t]*){3,}$|^[ \t]*(?:\*[ \t]*){3,}$|^[ \t]*(?:_[ \t]*){3,}$/gm, "");

	// HTML 标签与实体
	text = text.replace(/<\/?[A-Za-z][^>]*>/g, MARK);
	text = text
		.replace(/&nbsp;/gi, " ")
		.replace(/&amp;/gi, "&")
		.replace(/&lt;/gi, "<")
		.replace(/&gt;/gi, ">")
		.replace(/&quot;/gi, '"')
		.replace(/&#39;/gi, "'");

	// 转义字符与强调符号
	text = text.replace(/\\([\\`*_{}\[\]()#+\-.!<>|~$>])/g, "$1");
	text = text.replace(/(\*\*\*|\*\*|\*|___|__|_|~~|==)/g, "");
	text = text.replace(/`/g, "");
	// 货币符号：$3.5 -> 3.5
	text = text.replace(/\$(?=\d)/g, "");

	// 解析占位符：中文/中文标点之间直接删除，英文之间补一个空格
	text = text.replace(/[ \t]*\u0001[ \t]*/g, (match: string, offset: number, whole: string) => {
		const before = whole.slice(0, offset).trimEnd().slice(-1);
		const after = whole.slice(offset + match.length).trimStart().slice(0, 1);
		if (isCJKOrPunct(before) && isCJKOrPunct(after)) return "";
		return " ";
	});

	// 中文标点前后的空格
	text = text.replace(/[ \t]+(?=[，。！？；：、）】》”’!?,;:])/g, "");
	text = text.replace(/(?<=[，。！？；：、])[ \t]+/g, "");
	text = text.replace(/(?<=[（【《“‘(])[ \t]+/g, "");

	// 规整每一行：中文硬换行直接拼接，英文之间补空格
	const lines = text.split("\n").map((line) => line.replace(/[ \t]+/g, " ").trim());
	let out = "";
	for (const line of lines) {
		if (!line) {
			out += "\n";
			continue;
		}
		if (!out || out.endsWith("\n")) {
			out += line;
			continue;
		}
		out += (needsSpace(out, line) ? " " : "") + line;
	}
	return out.replace(/\n{2,}/g, "\n").trim();
}

const STOPPERS = "。！？!?；;…";
const CLOSERS = "”’\"'」』】）》〉)）";

const ABBREVIATIONS = new Set([
	"mr", "mrs", "ms", "dr", "prof", "st", "jr", "sr", "vs", "etc",
	"eg", "ie", "no", "fig", "approx", "dept", "inc", "ltd", "co", "corp",
]);

/** 按标点切句，保留标点。英文句点只在“看起来像句末”时切。 */
export function splitIntoSentences(text: string): string[] {
	const result: string[] = [];
	let buf = "";
	const flush = () => {
		const t = buf.trim();
		if (t) result.push(t);
		buf = "";
	};
	const len = text.length;

	for (let i = 0; i < len; i++) {
		const ch = text[i];
		if (ch === "\n") {
			flush();
			continue;
		}
		buf += ch;

		let stop = STOPPERS.includes(ch);

		if (!stop && ch === ".") {
			const prev = i > 0 ? text[i - 1] : "";
			let j = i + 1;
			while (j < len && (text[j] === " " || text[j] === "\t")) j++;
			const next = j < len ? text[j] : "";
			const spaceAfter = j >= len || text[i + 1] === " " || text[i + 1] === "\t";
			const prevIsDigit = /[0-9]/.test(prev);
			const word = (text.slice(Math.max(0, i - 12), i).match(/[A-Za-z]+$/) ?? [""])[0].toLowerCase();
			const isAbbreviation = ABBREVIATIONS.has(word) || /^[a-z]$/.test(word);
			// 情况一：句号后是空白 + 大写/中文/结尾
			if (!prevIsDigit && !isAbbreviation && spaceAfter && (/[A-Z\u4e00-\u9fff“"（(]/.test(next) || j >= len)) {
				stop = true;
			}
			// 情况二：文末
			if (!prevIsDigit && j >= len) stop = true;
		}

		if (!stop) continue;

		// 吸收连续的标点与后引号，例如 “……”“？！”、
		while (i + 1 < len) {
			const n = text[i + 1];
			if (STOPPERS.includes(n) || CLOSERS.includes(n)) {
				buf += n;
				i++;
			} else {
				break;
			}
		}
		flush();
	}
	flush();
	return result;
}

/** 把纯文本切成适合一次朗读的段落。 */
export function chunkText(plain: string, maxChars: number): string[] {
	const max = Math.max(40, Math.floor(maxChars));
	const chunks: string[] = [];
	const paragraphs = plain.split(/\n+/);

	for (const paragraph of paragraphs) {
		const trimmed = paragraph.trim();
		if (!trimmed) continue;

		const pieces: string[] = [];
		for (const sentence of splitIntoSentences(trimmed)) {
			if (sentence.length <= max) {
				pieces.push(sentence);
				continue;
			}
			// 长句先按逗号拆
			const parts = sentence.split(/(?<=[，,、：:；;—])/);
			let cur = "";
			for (const part of parts) {
				if (part.length > max) {
					if (cur) {
						pieces.push(cur);
						cur = "";
					}
					for (let i = 0; i < part.length; i += max) {
						pieces.push(part.slice(i, i + max));
					}
				} else if (cur && cur.length + part.length > max) {
					pieces.push(cur);
					cur = part;
				} else {
					cur += part;
				}
			}
			if (cur) pieces.push(cur);
		}

		// 合并较短的句子，减少请求次数
		let cur = "";
		for (const piece of pieces) {
			if (!cur) {
				cur = piece;
				continue;
			}
			const sep = needsSpace(cur, piece) ? " " : "";
			if (cur.length + sep.length + piece.length <= max) {
				cur += sep + piece;
			} else {
				chunks.push(cur);
				cur = piece;
			}
		}
		if (cur) chunks.push(cur);
	}

	return chunks
		.map((chunk) => chunk.trim())
		.filter((chunk) => chunk.length > 0);
}
