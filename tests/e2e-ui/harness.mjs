import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "../lib/chrome.mjs";
import { freePort, portUp } from "../lib/port-utils.mjs";
import { killTree } from "../lib/process-cleanup.mjs";

export const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));

export async function pickFreePort() {
	for (let i = 0; i < 40; i++) {
		const port = 8900 + Math.floor(Math.random() * 900);
		if (!(await portUp(port, "127.0.0.1", 150))) return port;
	}
	throw new Error("No free port >= 8900 found");
}

/**
 * 启动一个隔离的 keel 服务实例与无头 Chromium 页面，供基于真实界面操作的 E2E 旅程复用。
 */
export async function startUiSession(options = {}) {
	if (!CHROME_PATH) {
		return { skipped: true, reason: "Chrome/Chromium unavailable" };
	}
	const serverEntry = join(REPO_ROOT, "dist", "server", "index.js");
	if (!existsSync(serverEntry)) {
		throw new Error("dist/server/index.js not found — run `npm run build` first");
	}

	const port = await pickFreePort();
	const base = `http://127.0.0.1:${port}`;
	const rootDir = mkdtempSync(join(tmpdir(), "keel-e2e-ui-"));
	const workDir = join(rootDir, "work");
	const dataDir = join(rootDir, "data");
	const agentDir = join(rootDir, "agent");
	mkdirSync(workDir, { recursive: true });
	mkdirSync(dataDir, { recursive: true });
	mkdirSync(agentDir, { recursive: true });

	// 预置最小工作区文件与 git 仓库（供文件树、预览与 SCM 测试使用）
	writeFileSync(join(workDir, "README.md"), "# E2E Workspace\n\nHello UI test.\n", "utf8");
	writeFileSync(join(workDir, "sample.ts"), "export const answer = 42;\n", "utf8");
	if (options.initGit) {
		try {
			execFileSync("git", ["init"], { cwd: workDir, stdio: "ignore" });
			execFileSync("git", ["config", "user.email", "e2e@example.com"], { cwd: workDir, stdio: "ignore" });
			execFileSync("git", ["config", "user.name", "E2E"], { cwd: workDir, stdio: "ignore" });
			execFileSync("git", ["add", "README.md"], { cwd: workDir, stdio: "ignore" });
			execFileSync("git", ["commit", "-m", "init"], { cwd: workDir, stdio: "ignore" });
		} catch {}
	}

	// 预置 offline/dummy 模型，避免外网请求卡死 UI
	writeFileSync(join(agentDir, "auth.json"), JSON.stringify({ fastfail: { type: "api_key", key: "dummy" } }));
	writeFileSync(
		join(agentDir, "models.json"),
		JSON.stringify({
			providers: {
				fastfail: {
					api: "openai-completions",
					baseUrl: "http://127.0.0.1:1",
					apiKey: "dummy",
					models: [{ id: "fastfail-1", name: "FastFail" }],
				},
			},
		}),
	);

	const logPath = join(dataDir, "server.log");
	const logFd = openSync(logPath, "a");
	const env = {
		...process.env,
		KEEL_HOST: "127.0.0.1",
		KEEL_PORT: String(port),
		KEEL_DATA_DIR: dataDir,
		PI_CODING_AGENT_DIR: agentDir,
		KEEL_PLUGIN_CATALOG_URL: "off",
		KEEL_SDK: "bundled",
		KEEL_LOCALE: "zh",
		...(options.token ? { KEEL_TOKEN: options.token } : {}),
		...options.env,
	};

	// 工作区只认 --cwd / 上次打开的项目（服务端不再读 KEEL_CWD），不传就落在「请先打开一个项目」闸门上
	const server = spawn(process.execPath, [serverEntry, "--cwd", workDir], {
		cwd: REPO_ROOT,
		env,
		stdio: ["ignore", logFd, logFd],
		windowsHide: true,
	});

	let healthy = false;
	for (let i = 0; i < 100; i++) {
		try {
			const res = await fetch(`${base}/api/health`);
			if (res.ok) {
				healthy = true;
				break;
			}
		} catch {}
		await sleep(200);
	}
	if (!healthy) {
		if (server.pid) killTree(server.pid);
		freePort(port);
		throw new Error(`Server failed to start on ${base} (see ${logPath})`);
	}

	const browser = await chromium.launch({
		executablePath: CHROME_PATH,
		headless: options.headless !== false,
	});
	const context = await browser.newContext({ viewport: options.viewport ?? { width: 1280, height: 900 } });
	const page = await context.newPage();

	const pageErrors = [];
	const consoleErrors = [];
	page.on("pageerror", (err) => pageErrors.push(String(err)));
	page.on("console", (msg) => {
		if (msg.type() === "error") consoleErrors.push(msg.text());
	});

	const waitReady = async () => {
		await page.waitForSelector(".inputbox textarea", { timeout: 20000 });
		await page.waitForFunction(
			() => {
				const ta = document.querySelector(".inputbox textarea");
				return ta && !ta.disabled;
			},
			{ timeout: 20000 },
		);
		await sleep(250);
	};

	const cleanup = async () => {
		try {
			await context.close();
		} catch {}
		try {
			await browser.close();
		} catch {}
		if (server.pid) killTree(server.pid);
		freePort(port);
		try {
			rmSync(rootDir, { recursive: true, force: true });
		} catch {}
	};

	return {
		skipped: false,
		port,
		base,
		rootDir,
		workDir,
		dataDir,
		agentDir,
		browser,
		context,
		page,
		pageErrors,
		consoleErrors,
		waitReady,
		cleanup,
	};
}

/** 选一个模型：未选模型时发送按钮永远 disabled，任何「真发一轮」的旅程都得先走这里。 */
export async function pickModel(page, name = "FastFail") {
	const chip = page.locator(".chip-model").first();
	if (!(await chip.count())) return false;
	await chip.click();
	// 模型清单是异步拉的，菜单刚弹出时可能还是空的，等一会儿再找行
	const row = page.locator(".dd-menu-model .dd-item").filter({ hasText: name }).first();
	await row.waitFor({ timeout: 8000 }).catch(() => {});
	if (!(await row.count())) {
		await page.keyboard.press("Escape");
		return false;
	}
	await row.click();
	await page.waitForTimeout(300);
	return ((await chip.innerText()) || "").includes(name);
}

/** 顶栏条目会随会话状态在「顶栏内联」与「⋯ 溢出菜单」之间搬家，两种位置都试一遍。 */
export async function openBarItem(page, id) {
	const direct = page.locator(`[data-ui-id="${id}"]:visible`).first();
	if (await direct.count()) {
		await direct.click();
		return true;
	}
	const more = page.locator(".plugin-topbar-more > button").first();
	if (!(await more.count())) return false;
	await more.click();
	await page.waitForTimeout(300);
	const inMenu = page.locator(`.plugin-topbar-menu [data-ui-id="${id}"]:visible`).first();
	if (!(await inMenu.count())) {
		await page.keyboard.press("Escape");
		return false;
	}
	await inMenu.click();
	return true;
}

export function createRunner(suiteName) {
	let passed = 0;
	let failed = 0;
	const check = (name, ok, extra = "") => {
		if (ok) {
			passed++;
			console.log(`  ✓ ${name}`);
		} else {
			failed++;
			console.error(`  ✗ ${name}${extra ? ` — ${extra}` : ""}`);
		}
	};
	const summary = () => {
		console.log(`[${suiteName}] passed=${passed} failed=${failed}`);
		return failed === 0;
	};
	return { check, summary };
}
