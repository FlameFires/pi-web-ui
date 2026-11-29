import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { freePort } from "./lib/port-utils.mjs";

const REPO = fileURLToPath(new URL("../", import.meta.url));
const base = mkdtempSync(join(tmpdir(), "pi-lp-running-e2e-"));
const WORK = join(base, "WorkDir");
const DATA_DIR = join(base, "data");
const AGENT_DIR = join(base, "agent");
const PORT = 20000 + Math.floor(Math.random() * 8000);
mkdirSync(WORK, { recursive: true });
writeFileSync(join(WORK, "readme.txt"), "hello\n");

let passed = 0;
const check = (name, cond, extra = "") => {
	if (cond) {
		passed++;
		console.log(`  ✓ ${name}${extra ? ` — ${extra}` : ""}`);
	} else {
		console.log(`  ✗ FAIL: ${name}${extra ? ` — ${extra}` : ""}`);
		process.exitCode = 1;
	}
};

let server;
let browser;

async function waitServer() {
	for (let i = 0; i < 120; i++) {
		try {
			if ((await fetch(`http://localhost:${PORT}/api/health`)).ok) return;
		} catch {}
		await sleep(250);
	}
	throw new Error("server did not start");
}

async function until(fn, tries = 60, gapMs = 200) {
	for (let i = 0; i < tries; i++) {
		if (await fn()) return true;
		await sleep(gapMs);
	}
	return false;
}

async function main() {
	if (!CHROME_PATH) {
		console.log("⏭ SKIP：未找到 Chrome（设 PI_WEB_CHROME 或安装 Chrome/playwright chromium）");
		return;
	}
	server = spawn(process.execPath, [join(REPO, "dist", "server", "index.js")], {
		cwd: REPO,
		env: {
			...process.env,
			PI_WEB_PORT: String(PORT),
			PI_WEB_CWD: WORK,
			PI_WEB_DATA_DIR: DATA_DIR,
			PI_CODING_AGENT_SESSION_DIR: join(AGENT_DIR, "sessions"),
		},
		stdio: ["ignore", "pipe", "pipe"],
	});
	server.stderr.on("data", (d) => process.stdout.write(`[srv!] ${d}`));

	await waitServer();
	browser = await chromium.launch({
		executablePath: CHROME_PATH,
		headless: true,
		args: ["--no-sandbox", "--disable-dev-shm-usage"],
	});
	const context = await browser.newContext({ locale: "zh-CN" });
	const page = await context.newPage();
	const errors = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	page.on("console", (m) => {
		if (m.type() === "error") errors.push(m.text());
	});

	let activeWsRoute = null;
	await page.routeWebSocket(/\/ws/, (ws) => {
		const serverWs = ws.connectToServer();
		activeWsRoute = ws;
		ws.onMessage((message) => serverWs.send(message));
		serverWs.onMessage((message) => ws.send(message));
	});

	await page.goto(`http://localhost:${PORT}/`, { waitUntil: "domcontentloaded" });
	await page.waitForSelector(".chat-input, .inputbar, textarea", { timeout: 30000 });
	await until(async () => activeWsRoute !== null, 40, 200);
	await sleep(600);

	// 注入真实多引擎场景：正在运行的 pi 对话（小写 cwd）+ 另一引擎历史对话（大写 + 末尾斜杠 cwd）
	const runningTitle = "正在运行的实时对话";
	const otherHistoryTitle = "另一引擎历史对话";
	const mixedCaseFrame = {
		type: "conversations",
		activeId: "conv-running-1",
		conversations: [
			{
				id: "conv-running-1",
				title: runningTitle,
				cwd: WORK.toLowerCase(),
				messageCount: 2,
				isStreaming: true,
				isSubagent: false,
				rowKind: "open",
				engine: "pi",
				modified: Date.now(),
			},
			{
				id: "conv-other-2",
				title: otherHistoryTitle,
				cwd: `${WORK.toUpperCase()}\\`,
				messageCount: 1,
				isStreaming: false,
				isSubagent: false,
				rowKind: "history",
				engine: "claude",
				modified: Date.now() - 60_000,
			},
		],
	};
	activeWsRoute.send(JSON.stringify(mixedCaseFrame));

	const leftPanel = page.locator(".panel-left").first();
	const runningRow = leftPanel.locator(".lp-row").filter({ hasText: runningTitle });
	check(
		"多引擎不同大小写/斜杠 cwd 场景下，左侧栏显示正在运行的对话",
		await until(async () => (await runningRow.count()) === 1, 40, 150),
	);
	check(
		"项目头与运行行展示运行状态指示器",
		await until(
			async () =>
				(await leftPanel.locator(".lp-project-head-row.has-running .lp-project-running-dot").count()) === 1 &&
				(await runningRow.locator(".conv-indicator-slot").count()) > 0,
			20,
			150,
		),
	);
	check(
		"rowKind=history 的另一引擎对话不重复占活动行",
		(await leftPanel.locator(".lp-row").filter({ hasText: otherHistoryTitle }).count()) === 0,
	);
	check(
		"只渲染出一个项目分组（未因大小写不同拆成两个项目）",
		(await leftPanel.locator(".lp-project-head-row").count()) === 1,
		`projectHeaders=${await leftPanel.locator(".lp-project-head-row").count()}`,
	);

	// 模拟回合结算：conversations 帧里该对话变为 isStreaming=false, rowKind=history，同时服务端推送刷新后的 sessions 帧
	const settledSessionFile = join(
		AGENT_DIR,
		"sessions",
		"2026-11-29T15-00-00-000Z_01a1aa87-f85a-73f5-895d-f444ccb37fb9.jsonl",
	);
	activeWsRoute.send(
		JSON.stringify({
			type: "conversations",
			activeId: "conv-running-1",
			conversations: [
				{
					id: "conv-running-1",
					title: runningTitle,
					cwd: WORK.toLowerCase(),
					sessionId: "01a1aa87-f85a-73f5-895d-f444ccb37fb9",
					sessionFile: settledSessionFile,
					messageCount: 2,
					isStreaming: false,
					isSubagent: false,
					rowKind: "history",
					engine: "pi",
					modified: Date.now(),
				},
			],
		}),
	);
	activeWsRoute.send(
		JSON.stringify({
			type: "sessions",
			cwd: WORK,
			sessions: [
				{
					path: settledSessionFile,
					sessionId: "01a1aa87-f85a-73f5-895d-f444ccb37fb9",
					cwd: WORK,
					name: runningTitle,
					displayName: runningTitle,
					firstMessage: runningTitle,
					messageCount: 2,
					modified: Date.now(),
					engine: "pi",
				},
			],
		}),
	);
	check(
		"回合结算后（rowKind=history + 刷新 sessions）新对话仍显示在左侧历史行中",
		await until(
			async () => (await leftPanel.locator(".lp-row").filter({ hasText: runningTitle }).count()) === 1,
			40,
			150,
		),
	);

	const realErrors = errors.filter((e) => !/favicon|net::ERR|409 \(Conflict\)/.test(e));
	check("页面没有 JS 报错", realErrors.length === 0, realErrors.slice(0, 3).join(" | "));
	console.log(`\n${passed} checks passed`);
}

try {
	await main();
} catch (err) {
	console.error("test error:", err);
	process.exitCode = 1;
} finally {
	try {
		await browser?.close();
	} catch {}
	if (server?.pid) {
		try {
			server.kill("SIGKILL");
		} catch {}
	}
	freePort(PORT);
	await sleep(300);
	try {
		rmSync(base, { recursive: true, force: true });
	} catch {}
	process.exit(process.exitCode ?? 0);
}
