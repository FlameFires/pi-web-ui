/**
 * `obs_recall`：把「被 Sol-Pi 打包外置」的工具输出原文取回来。
 *
 * 背景：Sol-Pi 的 observation pack 把超过阈值的工具输出换成一小段占位符（里面只有
 * `id` / 原始字节数 / `estimated_tokens`），原文另存为
 * `<sessions>/<proj>/sol-pi/<sid>/observation-pack/objects/<id>.txt`。占位符上写着
 * 「call obs_recall with {"id":…,"offset":0} 继续用返回的 next_offset」——
 * 但 keel 这一侧从来没注册过这个工具（只在 `plan-mode` 的只读白名单与前端图标表里出现过），
 * 于是模型照做只会拿到「工具不存在」，只能绕道去 cat 那个文件（offset/next_offset 语义全丢）。
 *
 * 这份实现只做三件事：**定位对象文件 → 按 UTF-8 边界切片 → 告诉调用方下一段从哪读**。
 * 不重跑原命令、不缓存内容、不改任何文件。
 */
import { closeSync, fstatSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { Type } from "typebox";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";

/** 对象 id 的形状（`obs_` + 十六进制/字母数字）；严格校验，杜绝路径穿越。 */
const OBJECT_ID_RE = /^obs_[0-9a-zA-Z]{6,64}$/;
const DEFAULT_LIMIT = 8 * 1024;
const MAX_LIMIT = 32 * 1024;

export interface ObsRecallHost {
	/** pi 的会话根：`<agentDir>/sessions`。 */
	sessionsDir: string;
	/** 当前会话的转录文件；用于「先看本会话」的快路径。 */
	sessionFile?: () => string | undefined;
}

/** 会话转录路径 → 该会话的 objects 目录（`sol-pi/<sid>/observation-pack/objects`）。 */
export function objectsDirOfSessionFile(sessionFile: string): string | undefined {
	const name = basename(sessionFile);
	const underscore = name.lastIndexOf("_");
	if (underscore < 0) return undefined;
	const sid = name.slice(underscore + 1).replace(/\.jsonl$/, "");
	if (!sid) return undefined;
	return join(dirname(sessionFile), "sol-pi", sid, "observation-pack", "objects");
}

/**
 * 定位对象文件：先按当前会话（精确、一次 stat），再退回扫所有项目/会话（占位符可能来自
 * 另一个会话的历史，`id` 是内容哈希级别的唯一键，多处命中取最新）。
 */
export function findObservationObject(host: ObsRecallHost, id: string): string | undefined {
	const current = host.sessionFile?.();
	if (current) {
		const dir = objectsDirOfSessionFile(current);
		if (dir) {
			const candidate = join(dir, `${id}.txt`);
			try {
				if (statSync(candidate).isFile()) return candidate;
			} catch {
				// 本会话没有，继续走兜底扫描。
			}
		}
	}
	let projects: string[] = [];
	try {
		projects = readdirSync(host.sessionsDir, { withFileTypes: true })
			.filter((e) => e.isDirectory())
			.map((e) => join(host.sessionsDir, e.name));
	} catch {
		return undefined;
	}
	let best: { path: string; mtime: number } | undefined;
	for (const project of projects) {
		const solPi = join(project, "sol-pi");
		let sessions: string[] = [];
		try {
			sessions = readdirSync(solPi, { withFileTypes: true })
				.filter((e) => e.isDirectory())
				.map((e) => join(solPi, e.name));
		} catch {
			continue;
		}
		for (const session of sessions) {
			const candidate = join(session, "observation-pack", "objects", `${id}.txt`);
			try {
				const st = statSync(candidate);
				if (!st.isFile()) continue;
				if (!best || st.mtimeMs > best.mtime) best = { path: candidate, mtime: st.mtimeMs };
			} catch {
				// 没有就是没有，继续。
			}
		}
	}
	return best?.path;
}

/**
 * 按 UTF-8 边界切 Buffer：直接 `slice().toString()` 会把多字节字符劈成半个（变成 U+FFFD），
 * 续读时又劈一次，两边都读不全。这里把结尾不完整的续字节退掉，宁可少给几个字节。
 */
export function sliceUtf8(buffer: Buffer, offset: number, limit: number): { text: string; end: number } {
	const start = Math.max(0, Math.min(offset, buffer.length));
	const cut = Math.min(start + limit, buffer.length);
	// 逐字符前进：只看完整字符，凡是跨过 cut 的那个字符整块留给下一段。
	let i = start;
	while (i < cut) {
		const lead = buffer[i];
		const width = lead < 0x80 ? 1 : lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
		if (i + width > cut) break;
		i += width;
	}
	return { text: buffer.subarray(start, i).toString("utf8"), end: i };
}

export function makeObsRecallTool(host: ObsRecallHost): ToolDefinition {
	return {
		name: "obs_recall",
		label: "Recall packed tool output",
		description:
			"Read back the original text of a tool output that a context-packing layer replaced with a placeholder. Use the obs_ id shown in the placeholder; page through with the returned next_offset.",
		promptSnippet: "read back a packed-away tool output by its obs_ id",
		promptGuidelines: [
			"Only call obs_recall when the context shows a placeholder with an obs_ id — never re-run the original command just to see the output again",
			"Read one offset at a time (default 8 KB); stop as soon as the needed lines are covered",
		],
		parameters: Type.Object({
			id: Type.String({ description: "Placeholder id, e.g. obs_6f9117c303083e96a5ac659f" }),
			offset: Type.Optional(Type.Integer({ minimum: 0, description: "Byte offset to start from (default 0)" })),
			limit: Type.Optional(
				Type.Integer({ minimum: 1, maximum: MAX_LIMIT, description: "Bytes to return (default 8192, max 32768)" }),
			),
		}),
		execute: async (_toolCallId: string, params: unknown) => {
			const p = (params ?? {}) as { id?: unknown; offset?: unknown; limit?: unknown };
			const id = String(p.id ?? "").trim();
			if (!OBJECT_ID_RE.test(id)) {
				throw new Error(`obs_recall: invalid id "${id}" — expected the obs_… id from the placeholder`);
			}
			const path = findObservationObject(host, id);
			if (!path) {
				throw new Error(
					`obs_recall: no packed object "${id}" under ${host.sessionsDir} — the output may have expired or been cleaned up`,
				);
			}
			const offset = Number.isFinite(p.offset) ? Math.max(0, Math.trunc(Number(p.offset))) : 0;
			const limit = Number.isFinite(p.limit)
				? Math.max(1, Math.min(MAX_LIMIT, Math.trunc(Number(p.limit))))
				: DEFAULT_LIMIT;
			let totalBytes = 0;
			let chunk: Buffer;
			const fd = openSync(path, "r");
			try {
				totalBytes = fstatSync(fd).size;
				if (offset >= totalBytes) {
					return {
						content: [
							{ type: "text", text: `(end of object: total ${totalBytes} bytes, offset ${offset} is past it)` },
						],
						details: { id, total_bytes: totalBytes, next_offset: null, has_more: false },
					} as never;
				}
				const toRead = Math.min(limit, totalBytes - offset);
				chunk = Buffer.allocUnsafe(toRead);
				let bytesRead = 0;
				while (bytesRead < toRead) {
					const n = readSync(fd, chunk, bytesRead, toRead - bytesRead, offset + bytesRead);
					if (n <= 0) break;
					bytesRead += n;
				}
				if (bytesRead < toRead) chunk = chunk.subarray(0, bytesRead);
			} finally {
				closeSync(fd);
			}
			const { text, end: relEnd } = sliceUtf8(chunk, 0, limit);
			const end = offset + relEnd;
			const hasMore = end < totalBytes;
			const header = `[obs_recall ${id} · bytes ${offset}-${end}/${totalBytes}${hasMore ? ` · next_offset ${end}` : " · end"}]`;
			return {
				content: [{ type: "text", text: `${header}\n${text}` }],
				details: { id, offset, next_offset: hasMore ? end : null, total_bytes: totalBytes, has_more: hasMore },
			} as never;
		},
	} as unknown as ToolDefinition;
}
