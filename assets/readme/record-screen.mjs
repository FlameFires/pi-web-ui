#!/usr/bin/env node
// 真实屏幕录制版：用 macOS 原生采集（ffmpeg avfoundation，与 OBS 同底层 API）录整块屏幕，
// 真实光标一并录入；Playwright 以有头 Chrome 做原生全屏 + 真实点击/输入。
// 不裁剪、不缩放：录到的整屏原始像素直接作为成片（菜单栏/Dock 由用户预先隐藏）。
// 这与 CDP screencast（record-video.mjs）是两条完全不同的路径：这里是「真的在录屏」。
import { spawn, execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { CHROME_PATH, buildSampleProject, pickFreePort, seedSampleSessions } from "./record-media.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SERVER_ENTRY = join(REPO_ROOT, "dist", "server", "index.js");
const OUT = join(REPO_ROOT, "assets", "readme", "showcase-screen.mp4");

// macOS avfoundation 在这台机器上实测出帧约 30fps（请求 60 也只有 ~30），
// 用设备实际能力录制，避免虚假的高帧率标记。真正需要 60fps 用 record-video.mjs（CDP）。
const FPS = 30;

/**
 * Playwright 的 page.mouse.move 只移动页面内虚拟光标，不动 macOS 系统光标；
 * 而 avfoundation capture_cursor 录的是系统光标。编译一个极小的 Swift helper
 * 让系统光标跟随页面坐标，保证录屏里的光标轨迹是真实的。
 */
function buildMouseHelper() {
	const helper = join(tmpdir(), "keel-mousewarp");
	const src = join(tmpdir(), "keel-mousewarp.swift");
	writeFileSync(
		src,
		"import Cocoa\nlet a=CommandLine.arguments\nif a.count>=3,let x=Double(a[1]),let y=Double(a[2]){let h=NSScreen.main?.frame.height ?? 1080;CGWarpMouseCursorPosition(CGPoint(x:x,y:h-y))}\n",
		"utf8",
	);
	const r = spawnSync("swiftc", ["-o", helper, src, "-framework", "Cocoa"], { stdio: "ignore" });
	try {
		rmSync(src, { force: true });
	} catch {}
	return r.status === 0 ? helper : null;
}

/** 把 Finder（及本终端）激活到前台——用于录制开始前隐藏一切干扰，结束后可恢复。 */
function hideOtherWindows() {
	// 激活 Finder 会让终端/IDE 退到后台；随后 Chrome 由 playwright 启动并置前。
	try {
		execFileSync("osascript", ["-e", 'tell application "Finder" to activate'], { stdio: "ignore" });
	} catch {}
}

/** 运行 drive 步骤；这里复用与 record-video 相同的真实操作序列（鼠标/键盘都是真实事件）。 */
async function drive(page, warp, winOffset) {
	const move = async (x, y, hold = 260) => {
		// 页面内虚拟光标：驱动真实点击/悬停
		await page.mouse.move(x, y, { steps: 8 });
		// 系统光标：让 avfoundation 录到的光标轨迹与页面一致
		// clientX/Y -> screenX/Y 的偏移由窗口位置决定（顶部菜单栏+窗口栏）
		if (warp) {
			try {
				spawnSync(warp, [String(x + winOffset.x), String(y + winOffset.y)], { stdio: "ignore" });
			} catch {}
		}
		await sleep(hold);
	};
	const box = async (locator) => {
		const b = await locator.boundingBox();
		return b ? { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) } : null;
	};

	await move(960, 540, 900);

	// 文件预览
	const readmeRow = page.locator(".panel-right .file-item.file").filter({ hasText: "README.md" }).first();
	await readmeRow.waitFor({ timeout: 15000 });
	const rp = await box(readmeRow.locator(".file-name").first());
	if (rp) await move(rp.x, rp.y, 400);
	await readmeRow.locator(".file-name").first().click();
	await page.locator(".fp-overlay").first().waitFor({ timeout: 10000 });
	await sleep(1400);
	await page.locator(".fp-close").first().click();
	await sleep(500);

	// Git diff
	const gitTab = page.locator('.panel-right .slot-tab[title*="Git"]').first();
	const gp = await box(gitTab);
	if (gp) await move(gp.x, gp.y, 350);
	await gitTab.click();
	const scm = page.locator(".scm-view .scm-file").filter({ hasText: "palette.mjs" }).first();
	await scm.waitFor({ timeout: 10000 });
	const sp = await box(scm);
	if (sp) await move(sp.x, sp.y, 350);
	await scm.click();
	await sleep(1300);

	// 终端运行命令
	const terminalItem = page.locator('[data-bar-item="host:terminal"]:visible').first();
	if (await terminalItem.count()) {
		await terminalItem.click();
	} else {
		const more = page.locator(".plugin-topbar-more > button").first();
		if (await more.count()) {
			await more.click();
			await sleep(300);
			await page.locator('.plugin-topbar-menu [data-bar-item="host:terminal"]').first().click();
		}
	}
	const xterm = page.locator(".xterm").first();
	await xterm.waitFor({ timeout: 10000 });
	for (let i = 0; i < 20; i++) {
		const t =
			(await page
				.locator(".xterm-rows")
				.first()
				.innerText()
				.catch(() => "")) || "";
		if (t.trim()) break;
		await sleep(200);
	}
	const xp = await box(xterm);
	if (xp) await move(xp.x, xp.y, 300);
	await xterm.click();
	await page.keyboard.type("node src/palette.mjs", { delay: 60 });
	await sleep(400);
	await page.keyboard.press("Enter");
	await sleep(1200);

	// 多引擎切换菜单
	const engineBtn = page.locator(".engine-picker-btn").first();
	const ep = await box(engineBtn);
	if (ep) await move(ep.x, ep.y, 350);
	await engineBtn.click();
	await page.locator(".engine-picker-item .engine-badge").first().waitFor({ timeout: 10000 });
	await sleep(900);
	const items = page.locator(".engine-picker-item");
	const n = await items.count();
	for (let i = 0; i < Math.min(n, 5); i++) {
		const p = await box(items.nth(i));
		if (p) await move(p.x, p.y, 240);
	}
	await page.keyboard.press("Escape");
	await sleep(400);

	// 设置里的引擎列表
	const settings = page.locator('[data-bar-item="host:settings"]:visible').first();
	if (await settings.count()) {
		await settings.click();
	} else {
		const more = page.locator(".plugin-topbar-more > button").first();
		if (await more.count()) {
			await more.click();
			await sleep(300);
			const cand = page
				.locator('.plugin-topbar-menu [data-bar-item="host:settings"], .plugin-topbar-menu button:has-text("设置")')
				.first();
			if (await cand.count()) await cand.click();
		}
	}
	const modal = page.locator(".settings-modal").first();
	await modal.waitFor({ timeout: 10000 }).catch(() => {});
	const modelsTab = modal
		.locator("button.settings-tab")
		.filter({ hasText: /模型与服务商|Models & Providers/ })
		.first();
	if (await modelsTab.count()) {
		const tp = await box(modelsTab);
		if (tp) await move(tp.x, tp.y, 300);
		await modelsTab.click();
	}
	await move(960, 520, 1500);
	await page.keyboard.press("Escape");
	await sleep(400);

	// 输入框
	const textarea = page.locator(".inputbox textarea").first();
	const tap = await box(textarea);
	if (tap) await move(tap.x, tap.y, 350);
	await textarea.click();
	await textarea.type("Compare Pi, Claude Code, Codex, and OpenCode sessions in keel.", { delay: 45 });
	await sleep(1200);
}

async function main() {
	const port = await pickFreePort();
	const base = `http://127.0.0.1:${port}`;
	const root = mkdtempSync(join(tmpdir(), "keel-screen-"));
	const workDir = join(root, "color-notes");
	const dataDir = join(root, "data");
	const agentDir = join(root, "agent");
	mkdirSync(workDir, { recursive: true });
	mkdirSync(dataDir, { recursive: true });
	mkdirSync(agentDir, { recursive: true });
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

	let browser;
	let recorder;
	const mouseHelper = buildMouseHelper();
	if (!mouseHelper)
		console.warn("swiftc unavailable; system cursor will not follow (avfoundation still records a static cursor).");
	try {
		for (let i = 0; i < 100; i++) {
			try {
				if ((await fetch(`${base}/api/health`)).ok) break;
			} catch {}
			await sleep(200);
		}

		// 有头浏览器，先把窗口开到整屏尺寸，再触发 macOS 原生全屏。
		browser = await chromium.launch({
			executablePath: CHROME_PATH,
			headless: false,
			args: [
				"--no-sandbox",
				"--no-first-run",
				"--disable-bookmark-bar",
				"--window-position=0,0",
				"--window-size=1920,1080",
			],
		});
		const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
		await context.addInitScript(() => {
			localStorage.setItem("pi-web-ui:left-panel-width", "268");
		});
		const page = await context.newPage();
		await page.goto(base, { waitUntil: "networkidle" });
		await page.waitForSelector(".inputbox textarea:not([disabled])", { timeout: 20000 });
		await sleep(800);

		// 探测页面坐标 -> 屏幕坐标的偏移（有头窗口顶部 UI 占的高度）。
		// 必须先注册监听（立即返回），再 move，最后读取结果——否则 await 会阻塞 move。
		await page.evaluate(() => {
			window.__offset = null;
			const handler = (e) => {
				window.removeEventListener("mousemove", handler);
				window.__offset = { x: Math.round(e.screenX - e.clientX), y: Math.round(e.screenY - e.clientY) };
			};
			window.addEventListener("mousemove", handler);
		});
		await page.mouse.move(200, 200);
		await page.mouse.move(201, 201);
		await sleep(200);
		const winOffset = (await page.evaluate(() => window.__offset)) || { x: 0, y: 117 };
		console.log(`Window offset: ${JSON.stringify(winOffset)}`);

		// 把浏览器窗口提到最前面，并触发原生全屏（Cmd+Ctrl+F），让页面铺满整屏、无标签栏。
		await page.bringToFront();
		hideOtherWindows();
		await page.bringToFront();
		try {
			execFileSync(
				"osascript",
				["-e", 'tell application "System Events" to keystroke "f" using {command down, control down}'],
				{
					stdio: "ignore",
				},
			);
			await sleep(1200);
			console.log("Entered native fullscreen.");
		} catch {
			console.warn("Could not toggle native fullscreen; recording window as-is.");
		}
		// 全屏后重新探测光标偏移（全屏会改变窗口位置）
		await page.evaluate(() => {
			window.__offset = null;
			window.addEventListener(
				"mousemove",
				(e) => {
					window.__offset = { x: Math.round(e.screenX - e.clientX), y: Math.round(e.screenY - e.clientY) };
				},
				{ once: true },
			);
		});
		await page.mouse.move(300, 300);
		await page.mouse.move(301, 301);
		await sleep(200);
		const fsOffset = (await page.evaluate(() => window.__offset)) || winOffset;
		console.log(`Fullscreen cursor offset: ${JSON.stringify(fsOffset)}`);

		console.log("Starting REAL screen recording (avfoundation, 30fps, cursor on, full screen)...");
		// 直接录整屏原始像素到成片，不裁剪不缩放；录制完只需 remux 加 faststart。
		recorder = spawn(
			"ffmpeg",
			[
				"-hide_banner",
				"-loglevel",
				"error",
				"-f",
				"avfoundation",
				"-capture_cursor",
				"1",
				"-framerate",
				String(FPS),
				"-i",
				"0",
				"-t",
				"45",
				"-c:v",
				"libx264",
				"-preset",
				"ultrafast",
				"-b:v",
				"8M",
				"-pix_fmt",
				"yuv420p",
				"-movflags",
				"+faststart",
				"-y",
				OUT,
			],
			{ stdio: ["ignore", "ignore", "pipe"] },
		);
		let recErr = "";
		recorder.stderr.on("data", (d) => (recErr = (recErr + d).slice(-4000)));
		// 等录屏真正开始
		await sleep(1200);

		await drive(page, mouseHelper, fsOffset);
		await sleep(1200);
		console.log("Screen recording done.");

		// 停止录制（直接输出成片）
		recorder.kill("SIGINT");
		await new Promise((r) => recorder.once("close", r));
		if (recErr && !recErr.includes("NSKVONotifying")) console.warn("ffmpeg:", recErr.slice(-500));
		console.log(`Wrote ${OUT}`);
	} finally {
		if (recorder && !recorder.killed) recorder.kill("SIGINT");
		if (browser) await browser.close().catch(() => {});
		if (server.pid) {
			try {
				process.kill(server.pid, "SIGTERM");
			} catch {}
		}
		rmSync(root, { recursive: true, force: true });
		if (mouseHelper) {
			try {
				rmSync(mouseHelper, { force: true });
			} catch {}
		}
	}
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
