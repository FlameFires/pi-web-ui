#!/usr/bin/env node
/**
 * 桌面壳的本地开发入口（`npm run desktop:dev`）。
 *
 * 只做三件事，每件都只有一个来源：
 *   1. 壳产物过期才重编译 —— 判据是 `desktop/` + `browser/` + `package.json` 的**内容摘要**，
 *      不是 mtime、也不是「HEAD 变了就重编」：`git checkout -- <file>` / stash pop 会把 mtime 恢复成
 *      更早的时间（假「新鲜」），而改一个文档也会让 HEAD 变（假「过期」）。
 *      preload 缺前端调用的新方法时界面会在 mount 阶段抛错（#1085 的坑），所以宁可多编一次也别跳过。
 *   2. 前端指向谁：本机跑着 Vite（5173）就把壳的 Agent 地址指过去，热更新直接生效；
 *      没跑就用壳自己的产物。指向走 `KEEL_DESKTOP_URL` 环境变量（`desktop/main.ts` 的既有机制，
 *      仅未打包时生效），**不写用户的 `browser/settings.json`** —— 那是安装版的真配置，
 *      写进去以后关掉 dev 会留下一个指向已停服务的地址。
 *   3. 前台起 Electron：日志直接进这个终端，Ctrl+C 一起停。dev 栈（`npm run dev`）自己另开一个终端，
 *      壳不替它托管进程、也不猜它的状态。
 *
 * `--dry-run`：只报「会不会重编 / 会不会指向 Vite」，不编译也不启动（无 GUI 环境、排查时用）。
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WEB_PORT = 5173;
const KERNEL_PORTS = [8788, 8787];
const STAMP_FILE = join(ROOT, "node_modules", ".keel-desktop-build-stamp");
/** 壳产物：缺任何一个都得重编。 */
const OUTPUTS = ["dist/desktop/main.js", "dist/desktop/preload.cjs"];
/** 会进壳产物的源码树（`node_modules` / `dist` 跳过）。 */
const SOURCE_DIRS = ["desktop", "browser"];
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".cts", ".css", ".html", ".js", ".mjs", ".json"];

const log = (message) => console.log(`[desktop:dev] ${message}`);

function walkSources(dir, out) {
	const stack = [join(ROOT, dir)];
	while (stack.length) {
		const current = stack.pop();
		if (!existsSync(current)) continue;
		for (const entry of readdirSync(current, { withFileTypes: true })) {
			const full = join(current, entry.name);
			if (entry.isDirectory()) {
				if (entry.name === "node_modules" || entry.name === "dist") continue;
				stack.push(full);
				continue;
			}
			if (!SOURCE_EXTENSIONS.some((ext) => entry.name.endsWith(ext))) continue;
			out.push(full);
		}
	}
	return out;
}

/** 内容摘要：路径 + 内容一起进哈希，改名也算变；与 git 状态无关，切分支/恢复旧文件都能认出来。 */
function sourceDigest() {
	const files = SOURCE_DIRS.flatMap((dir) => walkSources(dir, []));
	files.push(join(ROOT, "package.json"));
	files.sort();
	const hash = createHash("sha256");
	for (const file of files) {
		hash.update(relative(ROOT, file));
		hash.update("\0");
		hash.update(readFileSync(file));
		hash.update("\0");
	}
	// 文件数进摘要：只在末尾被截断的空文件不会改变哈希前缀，但会让条目数变化
	hash.update(String(files.length));
	return hash.digest("hex");
}

function desktopBuildStale() {
	if (OUTPUTS.some((file) => !existsSync(join(ROOT, file)))) return "产物缺失";
	let stamped = "";
	try {
		stamped = readFileSync(STAMP_FILE, "utf-8").trim();
	} catch {}
	if (!stamped) return "没有编译印章";
	if (stamped !== sourceDigest()) return "壳源码或依赖清单变了";
	return null;
}

/** 端口就绪要自己试 IPv4 和 IPv6：Vite 常只绑 `::1`。 */
function portOpen(port) {
	const attempt = (host) =>
		new Promise((done) => {
			const socket = connect({ host, port });
			const settle = (open) => {
				socket.destroy();
				done(open);
			};
			socket.setTimeout(800, () => settle(false));
			socket.once("connect", () => settle(true));
			socket.once("error", () => settle(false));
		});
	return attempt("127.0.0.1").then((open) => open || attempt("::1"));
}

async function anyPortOpen(ports) {
	for (const port of ports) if (await portOpen(port)) return port;
	return null;
}

function run(command, args) {
	const result = spawnSync(command, args, { cwd: ROOT, stdio: "inherit", shell: process.platform === "win32" });
	if (result.status !== 0) process.exit(result.status ?? 1);
}

const dryRun = process.argv.includes("--dry-run");
const stale = desktopBuildStale();
if (stale) {
	if (dryRun) {
		// 只报结论不发编译（不给无 GUI 的环境留一副“一定要起窗口”的尾巴）；摘要打出来便于手工对印章
		log(`会重新编译壳（${stale}）· 源码摘要 ${sourceDigest().slice(0, 12)}`);
		process.exit(0);
	}
	log(`重新编译壳（${stale}）`);
	run("npm", ["run", "build:desktop"]);
	writeFileSync(STAMP_FILE, `${sourceDigest()}\n`, "utf-8");
} else {
	log("壳产物是最新的，跳过编译");
}

if (dryRun) {
	const vite = await anyPortOpen([WEB_PORT]);
	log(vite ? `会指向 Vite（http://localhost:${WEB_PORT}）并启动 Electron` : "会直接启动 Electron（没探到 Vite）");
	process.exit(0);
}

const electronPath = (await import("electron")).default;
if (typeof electronPath !== "string" || !existsSync(electronPath)) {
	log("没找到 electron 二进制，先跑 npm install");
	process.exit(1);
}

const env = { ...process.env };
const vite = await anyPortOpen([WEB_PORT]);
if (vite) {
	env.KEEL_DESKTOP_URL = `http://localhost:${WEB_PORT}`;
	const kernel = await anyPortOpen(KERNEL_PORTS);
	log(`前端指向 Vite（${env.KEEL_DESKTOP_URL}，改 web/src 即热更新）`);
	log(
		kernel
			? `内核在 ${kernel}，Vite 的 /api、/ws 代理要指到它（npm run dev 自带的那条就是 8788）`
			: "没探到内核：Vite 的 /api、/ws 会 502，先在另一个终端跑 npm run dev",
	);
} else {
	log(`没探到 Vite（${WEB_PORT}）：用壳自己的前端产物。要热更新先在另一个终端跑 npm run dev`);
}

log("启动 Electron（Ctrl+C 一起停）");
const child = spawn(electronPath, [join(ROOT, "dist", "desktop", "main.js")], {
	cwd: ROOT,
	stdio: "inherit",
	env,
});
child.on("exit", (code, signal) => process.exit(signal ? 0 : (code ?? 0)));
child.on("error", (error) => {
	log(`起不来：${error.message}`);
	process.exit(1);
});
// Ctrl+C 交给前台子进程收尾，别把 Electron 落成孤儿
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
