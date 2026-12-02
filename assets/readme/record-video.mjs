#!/usr/bin/env node
// 面向 Bilibili 的高帧率演示录制：用 CDP Page.screencast 从浏览器合成器直接抓帧，
// 保留每帧真实时间戳，最后用 ffmpeg 按时间戳补帧成恒定 60fps H.264（1080P）。
//
// 与 record-media.mjs 的区别：那个是逐帧 page.screenshot()（6fps 上限，GIF 用）；
// 这个不做逐帧截图，帧率不受截图耗时限制，适合发视频平台。
import { mkdirSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import {
	CHROME_PATH,
	buildSampleProject,
	centerOf,
	clickBarItem,
	ffmpeg,
	installCursor,
	launchBrowser,
	moveCursorTo,
	openWorkspace,
	pickFreePort,
	seedSampleSessions,
} from "./record-media.mjs";

const REPO_ROOT = process.cwd();
const SERVER_ENTRY = join(REPO_ROOT, "dist", "server", "index.js");
const OUT = join(REPO_ROOT, "assets", "readme", "showcase-60fps.mp4");
const FPS = 60;

/** 录一段：返回带时间戳的帧数组。 */
async function capture(page, drive) {
	const client = await page.context().newCDPSession(page);
	/** @type {{ data: Buffer, ts: number }[]} */
	const frames = [];
	let dropped = 0;
	client.on("Page.screencastFrame", (evt) => {
		try {
			const ts = typeof evt.metadata?.timestamp === "number" ? evt.metadata.timestamp : Date.now() / 1000;
			frames.push({ data: Buffer.from(evt.data, "base64"), ts });
		} catch {
			dropped++;
		}
		client.send("Page.screencastFrameAck", { sessionId: evt.sessionId }).catch(() => {});
	});

	await client.send("Page.startScreencast", {
		format: "jpeg",
		quality: 92,
		everyNthFrame: 1,
		maxWidth: 1920,
		maxHeight: 1080,
	});
	// 让合成器先稳定，避免开头几帧空白
	await sleep(400);
	await drive();
	await sleep(500);
	await client.send("Page.stopScreencast");
	await client.detach().catch(() => {});
	if (dropped) console.warn(`Dropped ${dropped} screencast frame(s).`);
	return frames;
}

/** 把带时间戳的帧用 concat demuxer 按真实时长拼接，再 fps=60 补帧。 */
async function encode(frames, workDir, fps = FPS) {
	if (frames.length < 2) throw new Error(`Not enough frames captured (${frames.length}).`);
	const listPath = join(workDir, "frames.txt");
	const lines = [];
	for (let i = 0; i < frames.length; i++) {
		const file = join(workDir, `f${String(i).padStart(5, "0")}.jpg`);
		writeFileSync(file, frames[i].data);
		const delta = i < frames.length - 1 ? frames[i + 1].ts - frames[i].ts : 0.8;
		const dur = Math.min(2, Math.max(1 / fps, delta));
		lines.push(`file '${file}'`, `duration ${dur.toFixed(5)}`);
	}
	// concat demuxer 需要最后一行再写一次 file（duration 只作用于前一文件）
	lines.push(`file '${join(workDir, `f${String(frames.length - 1).padStart(5, "0")}.jpg`)}'`);
	writeFileSync(listPath, lines.join("\n") + "\n", "utf8");

	await ffmpeg([
		"-f",
		"concat",
		"-safe",
		"0",
		"-i",
		listPath,
		"-vf",
		`fps=${fps},scale=1920:1080:flags=lanczos:in_range=full:out_range=tv,format=yuv420p`,
		"-c:v",
		"libx264",
		"-preset",
		"medium",
		"-crf",
		"16",
		"-b:v",
		"6M",
		"-maxrate",
		"8M",
		"-bufsize",
		"12M",
		"-pix_fmt",
		"yuv420p",
		"-color_range",
		"tv",
		"-movflags",
		"+faststart",
		"-r",
		String(fps),
		OUT,
	]);
}

/** 一段有节奏的演示：工作区 → 多引擎 → 输入框。 */
async function drive(page) {
	const slowMove = async (x, y, hold = 260) => {
		await moveCursorTo(page, x, y);
		await sleep(hold);
	};

	await slowMove(960, 540, 900);

	// README 预览
	const readmeRow = page.locator(".panel-right .file-item.file").filter({ hasText: "README.md" }).first();
	await readmeRow.waitFor({ timeout: 10000 });
	const rp = await centerOf(readmeRow.locator(".file-name").first());
	if (rp) await slowMove(rp.x, rp.y, 400);
	await readmeRow.locator(".file-name").first().click();
	await page.locator(".fp-overlay").first().waitFor({ timeout: 10000 });
	await sleep(1400);
	await page.locator(".fp-close").first().click();
	await sleep(500);

	// Git diff
	const gitTab = page.locator('.panel-right .slot-tab[title*="Git"]').first();
	const gp = await centerOf(gitTab);
	if (gp) await slowMove(gp.x, gp.y, 350);
	await gitTab.click();
	const scmFile = page.locator(".scm-view .scm-file").filter({ hasText: "palette.mjs" }).first();
	await scmFile.waitFor({ timeout: 10000 });
	const sp = await centerOf(scmFile);
	if (sp) await slowMove(sp.x, sp.y, 350);
	await scmFile.click();
	await sleep(1300);

	// 终端实跑
	await clickBarItem(page, "host:terminal");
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
		await sleep(200);
	}
	const xp = await centerOf(xterm);
	if (xp) await slowMove(xp.x, xp.y, 300);
	await xterm.click();
	await page.keyboard.type("node src/palette.mjs", { delay: 60 });
	await sleep(400);
	await page.keyboard.press("Enter");
	await sleep(1200);

	// 多引擎切换菜单
	const engineBtn = page.locator(".engine-picker-btn").first();
	const ep = await centerOf(engineBtn);
	if (ep) await slowMove(ep.x, ep.y, 350);
	await engineBtn.click();
	await page.locator(".engine-picker-item .engine-badge").first().waitFor({ timeout: 10000 });
	await sleep(900);
	const items = page.locator(".engine-picker-item");
	const n = await items.count();
	for (let i = 0; i < Math.min(n, 5); i++) {
		const pos = await centerOf(items.nth(i));
		if (pos) await slowMove(pos.x, pos.y, 240);
	}
	await page.keyboard.press("Escape");
	await sleep(400);

	// 设置里的引擎列表
	await clickBarItem(page, "host:settings");
	const modal = page.locator(".settings-modal").first();
	await modal.waitFor({ timeout: 10000 }).catch(() => {});
	const modelsTab = modal
		.locator("button.settings-tab")
		.filter({ hasText: /模型与服务商|Models & Providers/ })
		.first();
	if (await modelsTab.count()) {
		const tp = await centerOf(modelsTab);
		if (tp) await slowMove(tp.x, tp.y, 300);
		await modelsTab.click();
	}
	await slowMove(960, 520, 1500);
	await page.keyboard.press("Escape");
	await sleep(400);

	// 输入框打字
	const textarea = page.locator(".inputbox textarea").first();
	const tap = await centerOf(textarea);
	if (tap) await slowMove(tap.x, tap.y, 350);
	await textarea.click();
	await textarea
		.fill("Compare Pi, Claude Code, Codex, and OpenCode sessions in keel.", { timeout: 5000 })
		.catch(async () => {
			await textarea.type("Compare Pi, Claude Code, Codex, and OpenCode sessions in keel.", { delay: 45 });
		});
	await sleep(1200);
}

async function main() {
	if (!CHROME_PATH) throw new Error("Chrome/Chromium unavailable");
	const port = await pickFreePort();
	const base = `http://127.0.0.1:${port}`;
	const root = mkdtempSync(join(tmpdir(), "keel-hifps-video-"));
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
	try {
		for (let i = 0; i < 100; i++) {
			try {
				if ((await fetch(`${base}/api/health`)).ok) break;
			} catch {}
			await sleep(200);
		}
		browser = await launchBrowser();
		const { page } = await openWorkspace(browser, base);
		console.log("Capturing screencast frames...");
		const frames = await capture(page, () => drive(page));
		console.log(`Captured ${frames.length} frames, encoding ${FPS}fps H.264...`);
		await encode(frames, root, FPS);
		console.log(`Wrote ${OUT}`);
	} finally {
		if (browser) await browser.close().catch(() => {});
		if (server.pid) {
			try {
				process.kill(server.pid, "SIGTERM");
			} catch {}
		}
		rmSync(root, { recursive: true, force: true });
	}
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
