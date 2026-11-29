import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { freePort, portUp } from "./lib/port-utils.mjs";

const PORT = 8922;
const MOCK_PORT = 8923;
const URL = `http://127.0.0.1:${PORT}`;

const base = mkdtempSync(join(tmpdir(), "pi-sidebar-e2e-"));
const projA = join(base, "projA");
const projB = join(base, "projB");
const dataDir = join(base, "data");
const agentDir = join(base, "agent");
mkdirSync(projA, { recursive: true });
mkdirSync(projB, { recursive: true });
mkdirSync(dataDir, { recursive: true });
mkdirSync(agentDir, { recursive: true });

function projectSlug(cwd) {
	return `--${cwd.replace(/^[/\\]+/, "").replace(/[/:\\]/g, "-")}--`;
}

function seedSession(cwd, title, tsOffsetMs) {
	const dir = join(agentDir, "sessions", projectSlug(cwd));
	mkdirSync(dir, { recursive: true });
	const sid = randomUUID();
	const ts = new Date(Date.now() - tsOffsetMs);
	const stamp = ts.toISOString().replace(/[:.]/g, "-");
	const file = join(dir, `${stamp}_${sid}.jsonl`);
	const header = { type: "session", version: 3, id: sid, timestamp: ts.toISOString(), cwd };
	const u = {
		type: "message",
		id: "m1",
		parentId: null,
		timestamp: ts.toISOString(),
		message: { role: "user", content: [{ type: "text", text: title }], timestamp: ts.getTime() },
	};
	const a = {
		type: "message",
		id: "m2",
		parentId: "m1",
		timestamp: ts.toISOString(),
		message: {
			role: "assistant",
			content: [{ type: "text", text: `Reply to ${title}` }],
			api: "openai-completions",
			provider: "main",
			model: "mock-1",
			usage: {
				input: 1,
				output: 1,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 2,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "stop",
			timestamp: ts.getTime() + 100,
		},
	};
	writeFileSync(file, `${JSON.stringify(header)}\n${JSON.stringify(u)}\n${JSON.stringify(a)}\n`);
	return file;
}

seedSession(projA, "A-Session-1", 60_000);
seedSession(projA, "A-Session-2", 50_000);
seedSession(projA, "A-Session-3", 40_000);
seedSession(projB, "B-Session-1", 30_000);
seedSession(projB, "B-Session-2", 20_000);
seedSession(projB, "B-Session-3", 10_000);

const mock = createServer(async (req, res) => {
	let body = "";
	for await (const chunk of req) body += chunk;
	let payload = {};
	try {
		payload = JSON.parse(body);
	} catch {}
	res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
	res.write(
		`data: ${JSON.stringify({
			id: "mock",
			object: "chat.completion.chunk",
			created: Date.now(),
			model: payload.model || "mock-1",
			choices: [{ index: 0, delta: { content: "ok-reply" }, finish_reason: null }],
		})}\n\n`,
	);
	await sleep(200);
	res.write(
		`data: ${JSON.stringify({
			id: "mock",
			object: "chat.completion.chunk",
			created: Date.now(),
			model: payload.model || "mock-1",
			choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
		})}\n\n`,
	);
	res.write("data: [DONE]\n\n");
	res.end();
});
await new Promise((resolve) => mock.listen(MOCK_PORT, "127.0.0.1", resolve));

writeFileSync(join(agentDir, "auth.json"), JSON.stringify({ main: { type: "api_key", key: "mock" } }));
writeFileSync(
	join(agentDir, "models.json"),
	JSON.stringify({
		providers: {
			main: {
				api: "openai-completions",
				baseUrl: `http://127.0.0.1:${MOCK_PORT}`,
				apiKey: "mock",
				models: [{ id: "mock-1", name: "Mock 1", input: ["text"], contextWindow: 32000, maxTokens: 4096 }],
			},
		},
	}),
);
writeFileSync(
	join(dataDir, "client-state.json"),
	JSON.stringify({
		version: 1,
		clients: {
			default: {
				cwd: projA,
				workspaceRoots: [],
				projects: [
					{ path: projA, lastUsed: Date.now() },
					{ path: projB, lastUsed: Date.now() - 1000 },
				],
			},
		},
	}),
);

let failures = 0;
const check = (name, ok, extra = "") => {
	console.log(`${ok ? "✓" : "✗"} ${name}${extra ? " — " + extra : ""}`);
	if (!ok) failures++;
};

let server;
let browser;
try {
	try {
		await freePort(PORT);
	} catch {}
	await sleep(300);

	server = spawn("node", ["dist/server/index.js"], {
		cwd: process.cwd(),
		env: {
			...process.env,
			PI_WEB_PORT: String(PORT),
			PI_WEB_DATA_DIR: dataDir,
			PI_CODING_AGENT_DIR: agentDir,
			PI_WEB_CWD: projA,
			PI_WEB_NO_OPEN: "1",
		},
		stdio: "ignore",
	});
	for (let i = 0; i < 40 && !(await portUp(PORT)); i++) await sleep(250);
	check("server started", await portUp(PORT));

	browser = await chromium.launch(CHROME_PATH ? { executablePath: CHROME_PATH } : { channel: "msedge" });
	const page = await browser.newPage();
	await page.goto(URL);
	await page.waitForSelector(".panel-left .conv-title-text", { timeout: 15000 });
	await sleep(600);

	const setupClose = page.locator(".setup-modal .modal-close");
	if (await setupClose.isVisible().catch(() => false)) {
		await setupClose.click();
		await sleep(300);
	}

	const getTitles = async () =>
		(await page.locator(".panel-left .conv-title-text").allTextContents()).map((s) => s.trim());

	// 1. Expand projB if collapsed
	const projBHeader = page.locator(".lp-project-header-item", { hasText: "projB" });
	await projBHeader.click();
	await sleep(800);

	let titles = await getTitles();
	check(
		"initial projA sessions visible",
		["A-Session-1", "A-Session-2", "A-Session-3"].every((t) => titles.includes(t)),
		titles.join(", "),
	);
	check(
		"initial projB sessions visible",
		["B-Session-1", "B-Session-2", "B-Session-3"].every((t) => titles.includes(t)),
		titles.join(", "),
	);

	// 2. Click "+ 新对话" (New Chat) on projA -> must appear in the sidebar immediately!
	const clickNewChatOnProjA = async () => {
		const row = page.locator(".lp-project-head-row", { hasText: "projA" }).first();
		await row.hover();
		await row.locator(".lp-project-new-chat-btn").click();
	};
	await clickNewChatOnProjA();
	await sleep(800);
	titles = await getTitles();
	check(
		"new chat appears at the top of projA immediately",
		titles[0] === "新对话" || titles[0] === "New Chat",
		titles.join(", "),
	);

	// 3. Click B-Session-2 in projB, then A-Session-1 in projA, then B-Session-1 in projB
	await page.locator(".panel-left .conv-title-text", { hasText: "B-Session-2" }).click();
	await sleep(900);
	titles = await getTitles();
	check(
		"after clicking B-Session-2, all A & B sessions still visible",
		["A-Session-1", "A-Session-2", "A-Session-3", "B-Session-1", "B-Session-2", "B-Session-3"].every((t) =>
			titles.includes(t),
		),
		titles.join(", "),
	);

	await page.locator(".panel-left .conv-title-text", { hasText: "A-Session-1" }).click();
	await sleep(900);
	titles = await getTitles();
	check(
		"after clicking back to A-Session-1, all A & B sessions still visible",
		["A-Session-1", "A-Session-2", "A-Session-3", "B-Session-1", "B-Session-2", "B-Session-3"].every((t) =>
			titles.includes(t),
		),
		titles.join(", "),
	);

	await page.locator(".panel-left .conv-title-text", { hasText: "B-Session-1" }).click();
	await sleep(900);
	titles = await getTitles();
	check(
		"after clicking B-Session-1, all A & B sessions still visible",
		["A-Session-1", "A-Session-2", "A-Session-3", "B-Session-1", "B-Session-2", "B-Session-3"].every((t) =>
			titles.includes(t),
		),
		titles.join(", "),
	);

	// 4. Create a new chat, send a prompt, wait for completion, verify it stays in list!
	await clickNewChatOnProjA();
	await sleep(600);
	const textarea = page.locator("textarea").first();
	await textarea.fill("My Brand New Topic");
	await page.keyboard.press("Enter");
	await sleep(1500);
	titles = await getTitles();
	check(
		"prompted new chat stays visible after turn finishes",
		titles.some((t) => t.includes("My Brand New Topic")),
		titles.join(", "),
	);
	check(
		"existing A & B sessions still visible after new chat turn",
		["A-Session-1", "A-Session-2", "A-Session-3", "B-Session-1", "B-Session-2", "B-Session-3"].every((t) =>
			titles.includes(t),
		),
		titles.join(", "),
	);

	// 5. Reload page -> all sessions still present
	await page.reload();
	await page.waitForSelector(".panel-left .conv-title-text", { timeout: 15000 });
	await sleep(1000);
	titles = await getTitles();
	check(
		"after reload, all sessions including new one remain visible",
		["A-Session-1", "A-Session-2", "A-Session-3", "B-Session-1", "B-Session-2", "B-Session-3"].every((t) =>
			titles.includes(t),
		) && titles.some((t) => t.includes("My Brand New Topic")),
		titles.join(", "),
	);
	if (failures > 0) {
		const rows = await page.locator(".panel-left .lp-row").evaluateAll((els) =>
			els.map((el) => ({
				key: el.getAttribute("data-session-key"),
				cls: el.firstElementChild?.className,
				text: el.textContent?.trim(),
			})),
		);
		console.log("RENDERED ROWS:", JSON.stringify(rows, null, 2));
	}
} finally {
	await browser?.close().catch(() => {});
	server?.kill("SIGKILL");
	mock.close();
	rmSync(base, { recursive: true, force: true });
}

if (failures > 0) {
	console.error(`FAILED (${failures})`);
	process.exit(1);
}
console.log("ALL PASS");
