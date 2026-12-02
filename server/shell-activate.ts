/**
 * 出口三：**系统外壳委派**——把路径交给操作系统的桌面外壳（资源管理器 / 访达 / 桌面默认应用）。
 *
 * 为什么不走 `spawnChild`：那个出口是「常驻 / 受监护子进程」——我们拥有它的生命周期、收场必须
 * `stop()` 杀整棵进程树、且**总是 `windowsHide: true`**。这里发生的是**委派**：动作真正的发起者是目标
 * 外壳，我们起的进程只是「发给桌面外壳的一条消息」，火并即忘、永不收回，也没有任何可等待的回执。
 *
 * 所以本模块的 `windowsHide` 必须是 `false`，理由不是「怕弹黑窗」而是相反：Windows 上
 * `windowsHide: true` 会给子进程带 `STARTF_USESHOWWINDOW + SW_HIDE`（libuv `src/win/process.c` 的
 * `UV_PROCESS_WINDOWS_HIDE` 分支）。`explorer.exe` 收到 `/n,<dir>` 后把请求转交给已在运行的 shell
 * 去建窗口，新窗口**沿用这条隐藏的 show 状态** —— 用户看到的是「点了没反应」，而窗口其实存在
 * （`IsWindowVisible = false`，还会越积越多）。把这条委派塞进 `spawnChild` 就是这个后果（#960）。
 *
 * 三条边界：
 * - **不复用监护策略**：不建进程组、不注入 `NO_COLOR`、不返回 `stop()`（杀 explorer 毫无意义）。
 * - **`windowsHide: false` 是语义而不是疏忽**：POSIX 上它是 no-op，写出来是把「窗口才是产品」钉在代码里；
 *   显式值会压过进程级开关（`shared/hide-console-windows.ts` 的 `{ windowsHide: true, ...options }`），
 *   所以在装了那个开关的进程里也照样可见。
 * - **平台 argv 表只在这里**：调用方不要自己拼 `explorer.exe /select,` 之类，也不要再判断 `process.platform`。
 *
 * **Windows 上「谁来开」由注册表裁定，不由我们点名**：`explorer.exe /select,` 是直接点名叫资源管理器，
 * 绕过用户装好的替代管理器（Directory Opus / Total Commander 这类把默认动词登记在
 * `HKCR\Folder\shell` 上）。`revealLaunch()` 就是这条唯一判定口，详见它上面的注释。
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { dirname, join, win32 } from "node:path";
import { resolveDataDir } from "./uploads.js";
import { runProcess } from "./run-process.js";

/** 实际被委派的外壳：调用方拿它选提示文案，不必重复判断平台。 */
export type ShellName = "explorer" | "finder" | "xdg-open" | "file-manager";

export interface ShellLaunch {
	cmd: string;
	args: string[];
	shell: ShellName;
	/** 真正交给外壳的路径。默认等于入参：「定位一个文件」在替代管理器里退化成打开父目录时会不同。 */
	target?: string;
}

export interface ShellLaunchResult {
	ok: boolean;
	/** `ok === false` 时的原因（直接进用户可见的失败提示）。 */
	reason?: string;
}

/**
 * 「在文件管理器中显示某个路径」的平台 argv。
 * `xdg-open` 没有「选中某个文件」的通用语义，文件退化成打开所在目录（与 0.120.0 行为一致）。
 */
export function revealArgv(absPath: string, isDir: boolean, platform: NodeJS.Platform = process.platform): ShellLaunch {
	if (platform === "win32")
		return { cmd: "explorer.exe", args: isDir ? ["/n,", absPath] : ["/select,", absPath], shell: "explorer" };
	if (platform === "darwin") return { cmd: "open", args: isDir ? [absPath] : ["-R", absPath], shell: "finder" };
	return { cmd: "xdg-open", args: [isDir ? absPath : dirname(absPath)], shell: "xdg-open" };
}

/** 「用系统默认应用打开某个文件」的平台 argv。 */
export function openArgv(absPath: string, platform: NodeJS.Platform = process.platform): ShellLaunch {
	if (platform === "win32") return { cmd: "explorer.exe", args: [absPath], shell: "explorer" };
	if (platform === "darwin") return { cmd: "open", args: [absPath], shell: "finder" };
	return { cmd: "xdg-open", args: [absPath], shell: "xdg-open" };
}

/* ─────────────────── 替代文件管理器：注册表裁定 + 配置覆盖（Windows） ─────────────────── */

/** 打开命令里代表目标路径的占位符。 */
const PATH_PLACEHOLDER = "{path}";

/** 用户可覆盖的配置文件名（住 `<dataDir>`）：`{ "command": "...", "args": ["{path}"] }`。 */
const CONFIG_FILE = "file-manager.json";

/**
 * 已知替代管理器：键是**注册表里登记的那个 exe**（`HKCR\Folder\shell\<默认动词>\command` 的首段），
 * 值是真正能收一个路径的主程序。
 *
 * 为什么需要替身：Directory Opus 登记的 `dopusrt.exe /nodde /idlist,%I,%L` 是给 shell 用的 —— `%I`
 * 是二进制 idlist，外部拼不出来；`dopusrt.exe` 拿到裸路径（`/cmd:Go`、`/idlist,` 各种写法）实测
 * 全部 exit 0 但什么也不做。只有同目录的 `dopus.exe <路径>` 真能开窗，所以这里换人。
 * 新增一家 = 加一行（Total Commander 是 `totalcmd64.exe`，XYplorer 是 `xyplorer.exe`）。
 */
const KNOWN_FILE_MANAGERS: Record<string, (exe: string) => string> = {
	"dopusrt.exe": (exe) => win32.join(win32.dirname(exe), "dopus.exe"),
};

export interface FileManagerCommand {
	command: string;
	/** 参数模板，`{path}` 会被替换成目标路径。 */
	args: string[];
}

/** 读 `<dataDir>/file-manager.json`；没有 / 坏掉都当「没配」。 */
export function readFileManagerConfig(dataDir = resolveDataDir()): FileManagerCommand | null {
	try {
		const raw = JSON.parse(readFileSync(join(dataDir, CONFIG_FILE), "utf8")) as Partial<FileManagerCommand>;
		const command = typeof raw.command === "string" ? raw.command.trim() : "";
		if (!command) return null;
		const args = Array.isArray(raw.args) ? raw.args.filter((a): a is string => typeof a === "string") : [];
		return { command, args: args.length > 0 ? args : [PATH_PLACEHOLDER] };
	} catch {
		return null;
	}
}

/** 写 `<dataDir>/file-manager.json`（`null` = 删掉，回到自动探测）。设置页的保存按钮走这里。 */
export function writeFileManagerConfig(next: FileManagerCommand | null, dataDir = resolveDataDir()): void {
	const file = join(dataDir, CONFIG_FILE);
	if (!next) {
		rmSync(file, { force: true });
		return;
	}
	mkdirSync(dataDir, { recursive: true });
	writeFileSync(file, JSON.stringify({ command: next.command, args: next.args }, null, 2) + "\n");
}

/** 读一个注册表键的默认值（`reg query <key> /ve`）。认不出 / 没有都回 null。 */
export async function readRegistryDefault(key: string): Promise<string | null> {
	const reg = process.env.SystemRoot ? win32.join(process.env.SystemRoot, "System32", "reg.exe") : "reg.exe";
	const result = await runProcess({ cmd: reg, args: ["query", key, "/ve"], timeoutMs: 4000 });
	if (result.code !== 0) return null;
	// 输出形如 `    (默认)    REG_SZ    值` / `    (Default)    REG_EXPAND_SZ    值`，取第一处值行。
	const line = result.stdout.split(/\r?\n/).find((l) => /REG_(?:EXPAND_)?SZ\s/.test(l));
	return line ? (line.split(/REG_(?:EXPAND_)?SZ\s+/)[1] ?? "").trim() || null : null;
}

/**
 * 探测「用户装的文件管理器」：`HKCR\Folder\shell` 的默认动词就是它登记的名字，
 * 该动词的 `command` 给出 exe。命中已知表才返回，否则 null（回落到资源管理器）。
 */
export async function detectFileManagerOpener(
	read: (key: string) => Promise<string | null> = readRegistryDefault,
	/** 测试注入点：Windows 路径在本机之外（CI 跑 Linux）没有真实文件可查。 */
	exists: (path: string) => boolean = existsSync,
): Promise<FileManagerCommand | null> {
	const verb = await read("HKCR\\Folder\\shell");
	if (!verb || /^none$/i.test(verb)) return null;
	const commandLine = await read(`HKCR\\Folder\\shell\\${verb}\\command`);
	if (!commandLine) return null;
	const exe = commandLine.match(/^(?:"([^"]+)"|(\S+))/);
	const path = exe?.[1] ?? exe?.[2] ?? "";
	const exeName = path.split(/[\\/]/).pop()?.toLowerCase() ?? "";
	const replacement = KNOWN_FILE_MANAGERS[exeName];
	if (!replacement) return null;
	const opener = replacement(path);
	return exists(opener) ? { command: opener, args: [PATH_PLACEHOLDER] } : null;
}

export interface RevealDeps {
	platform?: NodeJS.Platform;
	/** 测试注入点：默认读注册表 / 配置文件。 */
	detect?: () => Promise<FileManagerCommand | null>;
	configured?: () => FileManagerCommand | null;
}

/**
 * 「在文件管理器中显示」的**唯一判定口**。
 *
 * - 非 Windows：平台 argv 表，一字未改。
 * - Windows 且配了 `<dataDir>/file-manager.json`：用用户的命令（B，覆盖一切）。
 * - Windows 且装了已知替代管理器：用它的主程序开目录（A，与「双击文件夹」落到同一个管理器）。
 * - 其余：`explorer.exe /select,`（行为与旧版一致）。
 *
 * 替代管理器没有跨家的「选中某个文件」命令行，所以探测来的那条路定位文件退化成打开父目录（与
 * `xdg-open` 同一种收口），提示文案按 `launch.target` 说话；用户自配命令则拿到原始路径。
 */
export async function revealLaunch(absPath: string, isDir: boolean, deps: RevealDeps = {}): Promise<ShellLaunch> {
	const platform = deps.platform ?? process.platform;
	if (platform !== "win32") return revealArgv(absPath, isDir, platform);
	let configured: FileManagerCommand | null = null;
	let opener: FileManagerCommand | null = null;
	try {
		configured = (deps.configured ?? readFileManagerConfig)();
		opener = configured ?? (await (deps.detect ?? detectFileManagerOpener)());
	} catch {
		opener = null;
	}
	if (!opener) return revealArgv(absPath, isDir, platform);
	// 用户自己配的命令拿到的是**原始路径**（`/select={path}` 才能选中文件）；
	// 只有探测来的替代管理器才因为「没有选中文件的命令行」退化成父目录。
	// 这一段只在 Windows 上执行，路径规则必须用 win32 语义：宿主是 Linux 时 `dirname("D:\a\b")` 会给出 "."。
	const target = configured || isDir ? absPath : win32.dirname(absPath);
	return {
		cmd: opener.command,
		args: opener.args.map((arg) => arg.split(PATH_PLACEHOLDER).join(target)),
		shell: "file-manager",
		target,
	};
}

export interface LaunchOptions {
	/** 等 `spawn` 事件的上限；超时按「已交出去」处理（外壳转发没有可观测回执，只能靠时序兜底）。 */
	timeoutMs?: number;
	/** 测试注入点；默认 `node:child_process` 的 `spawn`。 */
	spawnImpl?: (cmd: string, args: readonly string[], options: SpawnOptions) => ChildProcess;
}

/**
 * 委派一次「交给系统外壳」。返回 `{ ok: false, reason }` 而不是抛错：失败要变成用户可见的提示，
 * 而不是静默（「进程起来了」不等于「外壳接受了」）。
 */
export async function launchShell(
	cmd: string,
	args: readonly string[],
	options: LaunchOptions = {},
): Promise<ShellLaunchResult> {
	const spawnImpl = options.spawnImpl ?? ((c: string, a: readonly string[], o: SpawnOptions) => spawn(c, [...a], o));
	let child: ChildProcess;
	try {
		child = spawnImpl(cmd, args, { detached: true, stdio: "ignore", windowsHide: false });
	} catch (e) {
		return { ok: false, reason: (e as Error).message };
	}
	try {
		child.unref();
	} catch {}
	return new Promise<ShellLaunchResult>((resolve) => {
		let settled = false;
		let timer: NodeJS.Timeout | undefined;
		const settle = (result: ShellLaunchResult) => {
			if (settled) return;
			settled = true;
			if (timer) clearTimeout(timer);
			resolve(result);
		};
		child.once("spawn", () => settle({ ok: true }));
		child.once("error", (e) => settle({ ok: false, reason: e.message }));
		timer = setTimeout(() => settle({ ok: true }), options.timeoutMs ?? 3000);
		// 兜底定时器不该把进程留住：调用方等的是这次委派，不是一条 3 秒的尾巴。
		timer.unref?.();
	});
}
