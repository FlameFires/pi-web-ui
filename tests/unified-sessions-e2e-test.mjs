import { portUp } from "./lib/port-utils.mjs";
import { normalizePathKey } from "../dist/server/client-state.js";
import { projectKey } from "../dist/server/dsh/dsh-sessions.js";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const REPO_ROOT = fileURLToPath(new globalThis.URL("../", import.meta.url));
const PORT = Number(process.argv[2] || 8971);
const URL = `ws://localhost:${PORT}/ws`;

let failures = 0;
function check(name, ok, extra = "") {
	console.log(`${ok ? "✓" : "✗"} ${name}${extra ? " — " + extra : ""}`);
	if (!ok) failures++;
}

const baseTmp = mkdtempSync(join(tmpdir(), "pi-web-unified-e2e-"));
const workDir = join(baseTmp, "proj");
const dataDir = join(baseTmp, "data");
const agentDir = join(baseTmp, "agent");
mkdirSync(workDir, { recursive: true });
mkdirSync(dataDir, { recursive: true });
mkdirSync(agentDir, { recursive: true });

// 1. 预置 pi (.jsonl) 历史会话
function seedPiSession(id, cwd, text, tsMs = 1722700801000) {
	const safePath = `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
	const dir = join(agentDir, "sessions", safePath);
	mkdirSync(dir, { recursive: true });
	const file = join(dir, `2026-08-04T00-00-00-000Z_${id}.jsonl`);
	writeFileSync(
		file,
		[
			JSON.stringify({
				type: "session",
				version: 3,
				id,
				timestamp: "2026-08-04T00:00:00.000Z",
				cwd,
			}),
			JSON.stringify({
				type: "message",
				id: "m1",
				parentId: null,
				timestamp: "2026-08-04T00:00:01.000Z",
				message: {
					role: "user",
					content: [{ type: "text", text }],
					timestamp: tsMs,
				},
			}),
		].join("\n") + "\n",
	);
	return file;
}

// 2. 预置 dsh (dsh-sessions/<projectKey(cwd)>/<id>/session.jsonl) 历史会话
function seedDshSession(id, cwd, title, text, tsMs = 1722700802000) {
	const dir = join(dataDir, "dsh-sessions", projectKey(cwd), id);
	mkdirSync(dir, { recursive: true });
	const file = join(dir, "session.jsonl");
	writeFileSync(
		file,
		[
			JSON.stringify({
				type: "session",
				version: 1,
				id,
				cwd,
				title,
			}),
			JSON.stringify({
				type: "user/message",
				time: tsMs,
				data: {
					message: {
						role: "user",
						content: [{ type: "text", text }],
					},
				},
			}),
		].join("\n") + "\n",
	);
	return file;
}

// 3. 预置 claude (universal-sessions/claude/<cwdHash>/<id>.json) 历史会话
function seedClaudeSession(id, cwd, title, text, tsMs = 1722700803000) {
	const normKey = normalizePathKey(cwd);
	const hash = createHash("sha256").update(normKey).digest("hex").slice(0, 16);
	const dir = join(dataDir, "universal-sessions", "claude", hash);
	mkdirSync(dir, { recursive: true });
	const file = join(dir, `${id}.json`);
	writeFileSync(
		file,
		JSON.stringify(
			{
				id,
				engine: "claude",
				cwd,
				title,
				createdAt: tsMs,
				updatedAt: tsMs,
				messages: [
					{
						id: "u1",
						role: "user",
						content: [{ type: "text", text }],
						timestamp: tsMs,
					},
				],
			},
			null,
			2,
		),
	);
	return file;
}

const piFile = seedPiSession("pi-e2e-1", workDir, "UnifiedSearchToken pi alpha session");
const dshFile = seedDshSession(
	"dsh-e2e-1",
	workDir,
	"DSH UnifiedSearchToken beta",
	"UnifiedSearchToken dsh beta session",
);
const claudeFile = seedClaudeSession(
	"claude-e2e-1",
	workDir,
	"Claude UnifiedSearchToken gamma",
	"UnifiedSearchToken claude gamma session",
);

const servers = [];

async function startServer() {
	const proc = spawn("node", ["dist/server/index.js"], {
		cwd: REPO_ROOT,
		env: {
			...process.env,
			PI_WEB_PORT: String(PORT),
			PI_WEB_DATA_DIR: dataDir,
			PI_CODING_AGENT_DIR: agentDir,
			PI_WEB_CWD: workDir,
		},
		stdio: "ignore",
	});
	servers.push(proc);
	for (let i = 0; i < 40; i++) {
		await sleep(250);
		try {
			if (await portUp(PORT)) return;
		} catch {}
	}
	throw new Error(`server did not start on ${PORT}`);
}

function connect(url = URL, clientId = "unified-e2e-test") {
	return new Promise((resolve, reject) => {
		const ws = new WebSocket(url);
		const inbox = [];
		const waiters = [];
		const api = {
			ws,
			async next(pred, what, ms = 10000) {
				const existing = inbox.findIndex(pred);
				if (existing >= 0) return inbox.splice(existing, 1)[0];
				return new Promise((res, rej) => {
					const waiter = (m) => {
						if (pred(m)) {
							clearTimeout(t);
							res(m);
							return true;
						}
						return false;
					};
					const t = setTimeout(() => {
						const idx = waiters.indexOf(waiter);
						if (idx >= 0) waiters.splice(idx, 1);
						rej(new Error(`timeout waiting for ${what}`));
					}, ms);
					waiters.push(waiter);
				});
			},
			send(m) {
				ws.send(JSON.stringify(m));
			},
			drain() {
				inbox.length = 0;
			},
		};
		ws.onopen = () => {
			api.send({ type: "hello", clientId });
			resolve(api);
		};
		ws.onmessage = (ev) => {
			let msg;
			try {
				msg = JSON.parse(String(ev.data));
			} catch {
				return;
			}
			for (let i = 0; i < waiters.length; i++) {
				if (waiters[i](msg)) {
					waiters.splice(i, 1);
					return;
				}
			}
			inbox.push(msg);
		};
		ws.onerror = reject;
	});
}

async function run() {
	await startServer();
	const c = await connect();

	const stateMsg = (m) =>
		(m.type === "snapshot" || m.type === "snapshot_delta") && m.state && typeof m.state === "object";

	// 等待初始连接完成（pi 会话恢复）
	await c.next((m) => m.type === "ready", "ready (initial)");
	const initSnap = await c.next((m) => stateMsg(m) && m.state.sessionFile, "初始 snapshot（含 sessionFile）");
	check("初始 pi 会话已恢复", initSnap.state.sessionFile === piFile, initSnap.state.sessionFile);

	// a) 冷启动后 bootstrapUnifiedSessionIndex 预导入三引擎历史，list_sessions 返回多引擎会话
	let sessionsFrame = null;
	for (let attempt = 0; attempt < 10; attempt++) {
		c.send({ type: "list_sessions", path: workDir });
		const f = await c.next((m) => m.type === "sessions", `list_sessions attempt #${attempt + 1}`);
		sessionsFrame = f;
		const list = f.sessions ?? [];
		const engines = new Set(list.map((s) => s.engine).filter(Boolean));
		if (engines.has("pi") && engines.has("dsh") && engines.has("claude")) {
			break;
		}
		await sleep(250);
	}
	const listed = sessionsFrame?.sessions ?? [];
	const listedEngines = Array.from(new Set(listed.map((s) => s.engine ?? "unknown")));
	check(
		"a) 冷启动预导入后 list_sessions 返回 pi / dsh / claude 多引擎会话",
		listed.some((s) => s.engine === "pi" && s.path === piFile) &&
			listed.some((s) => s.engine === "dsh" && s.path === dshFile) &&
			listed.some((s) => s.engine === "claude" && (s.path === "claude-e2e-1" || s.sessionId === "claude-e2e-1")),
		`engines=${listedEngines.join(",")}, count=${listed.length}`,
	);

	// b) search_sessions 跨引擎搜出预置的多引擎历史会话
	c.send({ type: "search_sessions", reqId: 101, query: "UnifiedSearchToken" });
	const searchRes = await c.next(
		(m) => m.type === "session_search_results" && m.reqId === 101,
		"session_search_results",
	);
	const results = searchRes.results ?? [];
	const searchEngines = Array.from(new Set(results.map((r) => r.engine ?? "unknown")));
	check(
		"b) search_sessions 跨引擎搜出 pi / dsh / claude 历史会话",
		searchRes.ok === true &&
			results.some((r) => r.engine === "pi") &&
			results.some((r) => r.engine === "dsh") &&
			results.some((r) => r.engine === "claude"),
		`engines=${searchEngines.join(",")}, count=${results.length}`,
	);

	// d) switch_engine 带 handoff: true 切换至 claude 并给出交接提示
	c.drain();
	c.send({ type: "switch_engine", engine: "claude", handoff: true });
	const handoffNotice = await c.next(
		(m) => m.type === "notice" && m.level === "info" && typeof m.text === "string" && m.text.includes("CLAUDE"),
		"switch_engine handoff notice",
	);
	const claudeReady = await c.next((m) => m.type === "ready" && m.engine === "claude", "ready (claude)");
	check(
		"d) switch_engine(handoff: true) 切换至 claude 并推送交接提示",
		claudeReady.engine === "claude" && handoffNotice.text.includes("携带原对话上下文"),
		handoffNotice.text,
	);

	// c) delete_project_sessions 清空该项目下所有引擎（pi / dsh / claude）历史及磁盘文件
	c.drain();
	c.send({ type: "delete_project_sessions", path: workDir });
	// 等待空 sessions 帧与磁盘文件清理（跨引擎异步删文件可能稍晚于首帧）
	const emptySessions = await c.next(
		(m) => m.type === "sessions" && (m.sessions ?? []).length === 0,
		"delete_project_sessions 后下发空 sessions 帧",
	);
	let diskCleared = false;
	for (let i = 0; i < 20; i++) {
		if (!existsSync(piFile) && !existsSync(dshFile) && !existsSync(claudeFile)) {
			diskCleared = true;
			break;
		}
		await sleep(150);
	}
	check(
		"c1) delete_project_sessions 清空 pi / dsh / claude 三引擎磁盘文件",
		diskCleared,
		`pi=${existsSync(piFile)}, dsh=${existsSync(dshFile)}, claude=${existsSync(claudeFile)}`,
	);
	check("c2) delete_project_sessions 后下发空 sessions 帧", (emptySessions.sessions ?? []).length === 0);

	// 再次 list_sessions（并重连验证）不会闪回
	await sleep(400);
	c.drain();
	c.send({ type: "list_sessions", path: workDir });
	const afterList = await c.next((m) => m.type === "sessions", "再次 list_sessions");
	check(
		"c3) 再次 list_sessions 返回空列表（不会闪回）",
		(afterList.sessions ?? []).length === 0,
		`count=${(afterList.sessions ?? []).length}`,
	);

	const c2 = await connect(URL, "unified-e2e-verify");
	await c2.next((m) => m.type === "ready", "c2 ready");
	c2.send({ type: "list_sessions", path: workDir });
	const afterReconnect = await c2.next((m) => m.type === "sessions", "重连后 list_sessions");
	check(
		"c4) 新连接重连后 list_sessions 仍为空列表",
		(afterReconnect.sessions ?? []).length === 0,
		`count=${(afterReconnect.sessions ?? []).length}`,
	);

	c.ws.close();
	c2.ws.close();
}

try {
	await run();
} catch (err) {
	console.error("FATAL:", err?.message ?? err);
	failures++;
} finally {
	for (const s of servers) {
		if (s?.pid) {
			try {
				process.kill(s.pid, "SIGTERM");
			} catch {}
		}
	}
	await sleep(500);
	try {
		rmSync(baseTmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
	} catch {}
}
process.exit(failures === 0 ? 0 : 1);
