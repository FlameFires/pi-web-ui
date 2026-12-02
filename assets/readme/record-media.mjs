#!/usr/bin/env node
// 参考 Gemini scratch 中的 record-readme-media.mjs。
// 生成 assets/readme 下的工作区/多引擎 GIF、封面帧与 showcase.mp4 使用视频。
// 关键差异：每段用独立浏览器实例 + 截图/交互重试，规避 macOS Chrome 长截图会话偶发崩溃。
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { CHROME_PATH as TEST_CHROME_PATH } from "../../tests/lib/chrome.mjs";
import { portUp } from "../../tests/lib/port-utils.mjs";
import { killTree } from "../../tests/lib/process-cleanup.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../..");
const require = createRequire(join(REPO_ROOT, "package.json"));
const { chromium } = require("playwright-core");

const SERVER_ENTRY = join(REPO_ROOT, "dist", "server", "index.js");
const OUT_DIR = HERE;

// 录制连续两段共上百张截图，普通 Google Chrome 无头模式在 macOS 上容易崩；
// 优先用 Playwright 专用的 chrome-headless-shell，更稳。可用 KEEL_CHROME 手动覆盖。
function resolveChromePath() {
	if (process.env.KEEL_CHROME) return process.env.KEEL_CHROME;
	const shell = join(
		homedir(),
		"Library/Caches/ms-playwright/chromium_headless_shell-1228/chrome-headless-shell-mac-arm64/chrome-headless-shell",
	);
	if (existsSync(shell)) return shell;
	return TEST_CHROME_PATH;
}
export const CHROME_PATH = resolveChromePath();

export async function pickFreePort() {
	for (let i = 0; i < 40; i++) {
		const port = 8900 + Math.floor(Math.random() * 900);
		if (!(await portUp(port, "127.0.0.1", 150))) return port;
	}
	throw new Error("No free port >= 8900 found");
}

export function seedSampleSessions(agentDir, workDir) {
	const encoded = `--${workDir.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
	const sessDir = join(agentDir, "sessions", encoded);
	mkdirSync(sessDir, { recursive: true });

	const ts1 = "2026-12-02T08:00:00.000Z";
	const ts2 = "2026-12-02T08:00:05.000Z";
	const s1 = [
		{ type: "session", version: 3, id: "demo-palette-refactor", timestamp: ts1, cwd: workDir },
		{
			type: "message",
			id: "m1",
			parentId: null,
			timestamp: ts1,
			message: { role: "user", content: "为 color-notes 补充 Mint (#2DD4BF) 配色并检查输出格式" },
		},
		{
			type: "message",
			id: "m2",
			parentId: "m1",
			timestamp: ts2,
			message: {
				role: "assistant",
				content: [
					{
						type: "text",
						text: "已将 `Mint (#2DD4BF)` 加入 `src/palette.mjs`，并验证终端输出：\n\n```bash\n$ node src/palette.mjs\nPalette: Iris (#8B5CF6) · Coral (#FB7185) · Mint (#2DD4BF)\n```\n\n你可以在右侧 Git 面板中查看本次改动 diff。",
					},
				],
			},
		},
	];
	writeFileSync(
		join(sessDir, "2026-12-02T08-00-00-000Z_demo-palette-refactor.jsonl"),
		s1.map((r) => JSON.stringify(r)).join("\n") + "\n",
		"utf8",
	);

	const ts3 = "2026-12-02T07:50:00.000Z";
	const s2 = [
		{ type: "session", version: 3, id: "demo-readme-sync", timestamp: ts3, cwd: workDir },
		{
			type: "message",
			id: "m1",
			parentId: null,
			timestamp: ts3,
			message: { role: "user", content: "对比不同引擎下的会话历史与工作区工具能力" },
		},
		{
			type: "message",
			id: "m2",
			parentId: "m1",
			timestamp: "2026-12-02T07:50:06.000Z",
			message: {
				role: "assistant",
				content: [
					{
						type: "text",
						text: "keel 在同一工作区聚合了 **Pi、Claude Code、Codex、Antigravity、OpenCode、DSH 与 Pi Durable** 的会话与历史记录，支持零重启热切换，并共用右侧文件树、Git diff 与可停靠终端。",
					},
				],
			},
		},
	];
	writeFileSync(
		join(sessDir, "2026-12-02T07-50-00-000Z_demo-readme-sync.jsonl"),
		s2.map((r) => JSON.stringify(r)).join("\n") + "\n",
		"utf8",
	);
}

export function buildSampleProject(workDir) {
	mkdirSync(join(workDir, "src"), { recursive: true });
	writeFileSync(
		join(workDir, "README.md"),
		[
			"# Color Notes",
			"",
			"A small demo project for the keel README.",
			"",
			"## Try it",
			"",
			"```bash",
			"node src/palette.mjs",
			"```",
			"",
			"## Palette",
			"",
			"| Color | Hex |",
			"| --- | --- |",
			"| Iris | `#8B5CF6` |",
			"| Coral | `#FB7185` |",
			"| Mint | `#2DD4BF` |",
			"",
			"All files in this workspace are sample data.",
			"",
		].join("\n"),
		"utf8",
	);
	writeFileSync(
		join(workDir, "package.json"),
		JSON.stringify({ name: "color-notes", version: "1.0.0", private: true, type: "module" }, null, 2) + "\n",
		"utf8",
	);
	const palette = (withMint) =>
		[
			"const palette = [",
			'  { name: "Iris", hex: "#8B5CF6" },',
			'  { name: "Coral", hex: "#FB7185" },',
			...(withMint ? ['  { name: "Mint", hex: "#2DD4BF" },'] : []),
			"];",
			'console.log("Palette:", palette.map((c) => `${c.name} (${c.hex})`).join(" · "));',
			"",
		].join("\n");
	writeFileSync(join(workDir, "src", "palette.mjs"), palette(false), "utf8");

	execFileSync("git", ["init"], { cwd: workDir, stdio: "ignore" });
	execFileSync("git", ["config", "user.email", "demo@example.com"], { cwd: workDir, stdio: "ignore" });
	execFileSync("git", ["config", "user.name", "Demo"], { cwd: workDir, stdio: "ignore" });
	execFileSync("git", ["add", "."], { cwd: workDir, stdio: "ignore" });
	execFileSync("git", ["commit", "-m", "init color-notes"], { cwd: workDir, stdio: "ignore" });

	writeFileSync(join(workDir, "src", "palette.mjs"), palette(true), "utf8");
}

export async function installCursor(page) {
	await page.evaluate(() => {
		if (document.getElementById("readme-cursor")) return;
		const el = document.createElement("div");
		el.id = "readme-cursor";
		Object.assign(el.style, {
			position: "fixed",
			left: "-40px",
			top: "-40px",
			width: "18px",
			height: "18px",
			borderRadius: "50%",
			border: "2.5px solid #ffffff",
			background: "rgba(139, 92, 246, 0.55)",
			boxShadow: "0 2px 10px rgba(0, 0, 0, 0.45)",
			pointerEvents: "none",
			zIndex: "999999",
			transform: "translate(-50%, -50%)",
			transition: "left 80ms linear, top 80ms linear",
		});
		document.body.appendChild(el);
	});
}

export async function moveCursorTo(page, x, y) {
	await page.mouse.move(x, y, { steps: 6 });
	await page.evaluate(
		([cx, cy]) => {
			const el = document.getElementById("readme-cursor");
			if (el) {
				el.style.left = `${cx}px`;
				el.style.top = `${cy}px`;
			}
		},
		[x, y],
	);
}

export async function centerOf(locator) {
	const box = await locator.boundingBox();
	if (!box) return null;
	return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
}

export async function clickBarItem(page, id, snapFn) {
	const direct = page.locator(`[data-bar-item="${id}"]:visible`).first();
	if (await direct.count()) {
		const pos = await centerOf(direct);
		if (pos) await moveCursorTo(page, pos.x, pos.y);
		if (snapFn) await snapFn(2, 120);
		await direct.click();
		return true;
	}
	const more = page.locator(".plugin-topbar-more > button").first();
	if (!(await more.count())) return false;
	const morePos = await centerOf(more);
	if (morePos) await moveCursorTo(page, morePos.x, morePos.y);
	if (snapFn) await snapFn(1, 120);
	await more.click();
	await sleep(300);
	let inMenu = page.locator(`.plugin-topbar-menu [data-bar-item="${id}"]:visible`).first();
	if (!(await inMenu.count()) && id === "host:settings") {
		inMenu = page
			.locator(`.plugin-topbar-menu [data-tip*="设置"], .plugin-topbar-menu button:has-text("设置")`)
			.first();
	}
	if (!(await inMenu.count())) {
		await page.keyboard.press("Escape");
		return false;
	}
	const inMenuPos = await centerOf(inMenu);
	if (inMenuPos) await moveCursorTo(page, inMenuPos.x, inMenuPos.y);
	if (snapFn) await snapFn(2, 120);
	await inMenu.click();
	return true;
}

export function ffmpeg(args) {
	return new Promise((accept, reject) => {
		const child = spawn("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", ...args], {
			stdio: ["ignore", "ignore", "pipe"],
		});
		let error = "";
		child.stderr.on("data", (d) => {
			error = (error + d).slice(-8000);
		});
		child.on("error", reject);
		child.on("close", (code) => (code === 0 ? accept() : reject(new Error(error || `ffmpeg exited ${code}`))));
	});
}

export async function launchBrowser() {
	return chromium.launch({
		executablePath: CHROME_PATH,
		headless: true,
		args: ["--no-sandbox", "--disable-gpu-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
	});
}

export async function openWorkspace(browser, base) {
	const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
	await context.addInitScript(() => {
		localStorage.setItem("pi-web-ui:left-panel-width", "268");
	});
	const page = await context.newPage();
	await page.goto(base, { waitUntil: "networkidle" });
	await page.waitForSelector(".inputbox textarea:not([disabled])", { timeout: 20000 });
	await sleep(600);
	await installCursor(page);
	return { context, page };
}

// 带重试的截图：Chrome 偶发 target closed 时重试（保留已录帧）。
function makeSnap(page, framesDir, label) {
	let index = 0;
	const snap = async (count = 1, delayMs = 40) => {
		for (let i = 0; i < count; i++) {
			const file = join(framesDir, `${String(index++).padStart(5, "0")}.png`);
			for (let attempt = 0; attempt < 3; attempt++) {
				try {
					await page.screenshot({ path: file });
					break;
				} catch (err) {
					if (attempt === 2) throw err;
					console.error(`[${label}] screenshot retry ${attempt + 1}: ${err.message.split("\n")[0]}`);
					await sleep(500);
				}
			}
			if (delayMs > 0) await sleep(Math.min(delayMs, 40));
		}
	};
	snap.index = () => index;
	return snap;
}

async function recordWorkspace(base, framesDir) {
	const browser = await launchBrowser();
	try {
		const { page } = await openWorkspace(browser, base);
		const snap = makeSnap(page, framesDir, "workspace");

		await moveCursorTo(page, 960, 540);
		await snap(6, 150);

		const readmeRow = page.locator(".panel-right .file-item.file").filter({ hasText: "README.md" }).first();
		await readmeRow.waitFor({ timeout: 10000 });
		const readmePos = await centerOf(readmeRow.locator(".file-name").first());
		if (readmePos) await moveCursorTo(page, readmePos.x, readmePos.y);
		await snap(2, 120);
		await readmeRow.locator(".file-name").first().click();
		await page.locator(".fp-overlay").first().waitFor({ timeout: 10000 });
		await sleep(400);
		await snap(11, 150);

		const fpClose = page.locator(".fp-close").first();
		const closePos = await centerOf(fpClose);
		if (closePos) await moveCursorTo(page, closePos.x, closePos.y);
		await snap(2, 120);
		await fpClose.click();
		await page
			.locator(".fp-overlay")
			.first()
			.waitFor({ state: "detached", timeout: 5000 })
			.catch(() => {});
		await snap(2, 150);

		const gitTab = page.locator('.panel-right .slot-tab[title*="Git"]').first();
		const gitPos = await centerOf(gitTab);
		if (gitPos) await moveCursorTo(page, gitPos.x, gitPos.y);
		await snap(2, 120);
		await gitTab.click();
		const scmFile = page.locator(".scm-view .scm-file").filter({ hasText: "palette.mjs" }).first();
		await scmFile.waitFor({ timeout: 10000 });
		const scmPos = await centerOf(scmFile);
		if (scmPos) await moveCursorTo(page, scmPos.x, scmPos.y);
		await snap(2, 120);
		await scmFile.click();
		await sleep(400);
		await snap(8, 150);

		await clickBarItem(page, "host:terminal", snap);
		const xterm = page.locator(".xterm").first();
		await xterm.waitFor({ timeout: 10000 });
		for (let i = 0; i < 20; i++) {
			const txt =
				(await page
					.locator(".xterm-rows")
					.first()
					.innerText()
					.catch(() => "")) || "";
			if (txt.trim()) break;
			await sleep(250);
		}
		const xtermPos = await centerOf(xterm);
		if (xtermPos) await moveCursorTo(page, xtermPos.x, xtermPos.y);
		await xterm.click();
		await snap(2, 150);
		await page.keyboard.type("node src/palette.mjs", { delay: 35 });
		await snap(3, 150);
		await page.keyboard.press("Enter");
		await sleep(600);
		await snap(12, 150);
	} finally {
		await browser.close().catch(() => {});
	}
}

async function recordEngines(base, framesDir) {
	const browser = await launchBrowser();
	try {
		const { page } = await openWorkspace(browser, base);
		const snap = makeSnap(page, framesDir, "engines");

		const histItem = page
			.locator(".panel-left .lp-hist-item, .panel-left .session-item, .panel-left .lp-row")
			.filter({ hasText: /color-notes|对比不同引擎/ })
			.first();
		if (await histItem.count()) {
			const hPos = await centerOf(histItem);
			if (hPos) await moveCursorTo(page, hPos.x, hPos.y);
			await snap(2, 40);
			await histItem.click();
			await sleep(500);
			await snap(8, 40);
		}

		const splitBtn = page.locator(".lp-new-chat-engine-btn").first();
		await splitBtn.waitFor({ timeout: 10000 });
		const splitPos = await centerOf(splitBtn);
		if (splitPos) await moveCursorTo(page, splitPos.x, splitPos.y);
		await snap(3, 40);
		await splitBtn.click();
		const newChatMenu = page.locator(".lp-new-chat-engine-menu").first();
		await newChatMenu.waitFor({ timeout: 10000 });
		await sleep(400);
		const menuItems = newChatMenu.locator("button, [role='menuitem']");
		const menuCount = await menuItems.count();
		for (let i = 0; i < Math.min(menuCount, 6); i++) {
			const pos = await centerOf(menuItems.nth(i));
			if (pos) await moveCursorTo(page, pos.x, pos.y);
			await snap(3, 40);
		}
		const engPosterIndex = Math.max(0, snap.index() - 2);
		await page.keyboard.press("Escape");
		await sleep(200);

		const engineBtn = page.locator(".engine-picker-btn").first();
		await engineBtn.waitFor({ timeout: 10000 });
		const engBtnPos = await centerOf(engineBtn);
		if (engBtnPos) await moveCursorTo(page, engBtnPos.x, engBtnPos.y);
		await snap(4, 150);
		await engineBtn.click();
		await page.locator(".engine-picker-menu").first().waitFor({ timeout: 10000 });
		await page.locator(".engine-picker-item .engine-badge").first().waitFor({ timeout: 10000 });
		await sleep(400);
		const items = page.locator(".engine-picker-item");
		const itemCount = await items.count();
		for (let i = 0; i < Math.min(itemCount, 5); i++) {
			const pos = await centerOf(items.nth(i));
			if (pos) await moveCursorTo(page, pos.x, pos.y);
			await snap(3, 150);
		}
		await page.keyboard.press("Escape");
		await sleep(250);

		await clickBarItem(page, "host:settings", snap);
		const modal = page.locator(".settings-modal").first();
		try {
			await modal.waitFor({ timeout: 10000 });
		} catch {
			// 设置弹窗没打开也不致命，保留已有帧继续合成
			return;
		}
		// 引擎列表就在「模型与服务商」页签顶部，没必要再点一个不存在的「智能体引擎」页签
		const modelsTab = modal
			.locator("button.settings-tab")
			.filter({ hasText: /模型与服务商|Models & Providers/ })
			.first();
		if (await modelsTab.count()) {
			const tabPos = await centerOf(modelsTab);
			if (tabPos) await moveCursorTo(page, tabPos.x, tabPos.y);
			await snap(2, 120);
			await modelsTab.click();
		}
		await sleep(500);
		await moveCursorTo(page, 960, 520);
		await snap(16, 150);

		await page.keyboard.press("Escape");
		await modal.waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
		await sleep(300);

		const textarea = page.locator(".inputbox textarea").first();
		const taPos = await centerOf(textarea);
		if (taPos) await moveCursorTo(page, taPos.x, taPos.y);
		await textarea.click();
		await snap(2, 120);
		await textarea.fill("Compare Pi, Claude Code, Codex, and OpenCode sessions in keel.");
		await snap(8, 40);
	} finally {
		await browser.close().catch(() => {});
	}
}

async function countFrames(dir) {
	const { readdir } = await import("node:fs/promises");
	const files = (await readdir(dir)).filter((f) => /^\d{5}\.png$/.test(f));
	return files.length;
}

async function main() {
	if (!CHROME_PATH) throw new Error("Chrome/Chromium unavailable");
	const port = await pickFreePort();
	const base = `http://127.0.0.1:${port}`;
	const rootDir = mkdtempSync(join(tmpdir(), "keel-readme-media-"));
	const workDir = join(rootDir, "color-notes");
	const dataDir = join(rootDir, "data");
	const agentDir = join(rootDir, "agent");
	const wsFramesDir = join(rootDir, "workspace-frames");
	const engFramesDir = join(rootDir, "engines-frames");
	mkdirSync(workDir, { recursive: true });
	mkdirSync(dataDir, { recursive: true });
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(wsFramesDir, { recursive: true });
	mkdirSync(engFramesDir, { recursive: true });
	mkdirSync(OUT_DIR, { recursive: true });

	buildSampleProject(workDir);
	seedSampleSessions(agentDir, workDir);

	writeFileSync(join(agentDir, "auth.json"), JSON.stringify({ demo: { type: "api_key", key: "dummy" } }));
	writeFileSync(
		join(agentDir, "models.json"),
		JSON.stringify({
			providers: {
				demo: {
					api: "openai-completions",
					baseUrl: "http://127.0.0.1:1",
					apiKey: "dummy",
					models: [{ id: "claude-sonnet-4", name: "Claude Sonnet 4" }],
				},
			},
		}),
	);

	const logFd = openSync(join(dataDir, "server.log"), "a");
	const server = spawn(process.execPath, [SERVER_ENTRY, "--cwd", workDir], {
		cwd: REPO_ROOT,
		env: {
			...process.env,
			KEEL_HOST: "127.0.0.1",
			KEEL_PORT: String(port),
			KEEL_DATA_DIR: dataDir,
			PI_CODING_AGENT_DIR: agentDir,
			KEEL_PLUGIN_CATALOG_URL: "off",
			KEEL_SDK: "bundled",
			KEEL_LOCALE: "zh",
		},
		stdio: ["ignore", logFd, logFd],
		windowsHide: true,
	});

	try {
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
		if (!healthy) throw new Error("Server failed to become healthy");

		console.log("Recording workspace sequence...");
		await recordWorkspace(base, wsFramesDir);
		const wsIndex = await countFrames(wsFramesDir);
		console.log(`Recorded ${wsIndex} workspace frames.`);

		console.log("Recording engines sequence...");
		await recordEngines(base, engFramesDir);
		const engIndex = await countFrames(engFramesDir);
		console.log(`Recorded ${engIndex} engines frames.`);

		const fps = 6;
		console.log("Building workspace.gif...");
		await ffmpeg([
			"-framerate",
			String(fps),
			"-i",
			join(wsFramesDir, "%05d.png"),
			"-filter_complex_threads",
			"1",
			"-filter_complex",
			"[0:v]scale=1440:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=sierra2_4a:diff_mode=rectangle",
			"-loop",
			"0",
			join(OUT_DIR, "workspace.gif"),
		]);
		const wsPoster = String(Math.min(14, wsIndex - 1)).padStart(5, "0");
		copyFileSync(join(wsFramesDir, `${wsPoster}.png`), join(OUT_DIR, "workspace-poster.png"));

		console.log("Building engines.gif...");
		await ffmpeg([
			"-framerate",
			String(fps),
			"-i",
			join(engFramesDir, "%05d.png"),
			"-filter_complex_threads",
			"1",
			"-filter_complex",
			"[0:v]scale=1440:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=sierra2_4a:diff_mode=rectangle",
			"-loop",
			"0",
			join(OUT_DIR, "engines.gif"),
		]);
		const engPoster = String(Math.min(42, engIndex - 1)).padStart(5, "0");
		copyFileSync(join(engFramesDir, `${engPoster}.png`), join(OUT_DIR, "engines-poster.png"));

		console.log("Building showcase.mp4...");
		await ffmpeg([
			"-framerate",
			String(fps),
			"-i",
			join(wsFramesDir, "%05d.png"),
			"-framerate",
			String(fps),
			"-i",
			join(engFramesDir, "%05d.png"),
			"-filter_complex_threads",
			"1",
			"-filter_complex",
			"[0:v]setsar=1,setpts=PTS-STARTPTS[a];[1:v]setsar=1,setpts=PTS-STARTPTS[b];[a][b]concat=n=2:v=1:a=0,fps=24,format=yuv420p[out]",
			"-map",
			"[out]",
			"-c:v",
			"libx264",
			"-preset",
			"medium",
			"-crf",
			"20",
			"-movflags",
			"+faststart",
			join(OUT_DIR, "showcase.mp4"),
		]);

		console.log("All README media built successfully!");
	} finally {
		if (server.pid) killTree(server.pid);
		rmSync(rootDir, { recursive: true, force: true });
	}
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	main().catch((err) => {
		console.error(err);
		process.exit(1);
	});
}
