/**
 * 桌面壳发布判定与更新频道同步的单一事实源（纯函数，不执行外部命令）。
 *
 * 解决的问题：
 * 桌面标准安装包已是纯壳包（内核走全局 npm 包 keel-agent），多数发版只改了服务端/前端，
 * 桌面壳本身没有变动。此模块负责：
 * 1. 从 `desktop/electron-builder.yml` 推导桌面壳的真实输入闭包（源码 + 打包工具 + 壳依赖包）；
 * 2. 判定两个版本之间桌面壳是否真的发生变化（忽略纯内核改动与 `PROTOCOL_VERSION` 常规同步）；
 * 3. 改写 `latest*.yml` 的产物地址：
 *    - 滚动频道 `desktop-latest`（新壳 generic provider）：指向真实版本 tag 的绝对下载 URL；
 *    - 兼容回填到未出桌面包的 `vX.Y.Z` Release（旧壳 github provider）：
 *      Windows/Linux 用 `../<baseTag>/<file>`、macOS 用绝对 URL，保持 `version` 为上次桌面版本，
 *      确保旧壳检查更新既不 404 也不误弹升级。
 */
import yaml from "js-yaml";

export const DESKTOP_CHANNEL_TAG = "desktop-latest";
export const DESKTOP_CHANNEL_META = "desktop-release.json";
export const DESKTOP_REUSED_META = "desktop-reused.json";
export const DEFAULT_DESKTOP_REPO = "xing-shuyin/keel";

export const SHELL_TOOLING_FILES = new Set([
	"web/public/icons/icon-1024.png",
	"scripts/build-browser.mjs",
	"scripts/mac-after-sign.mjs",
	"scripts/gen-shell-deps.mjs",
	"scripts/refresh-win-release-metadata.mjs",
]);

export const SHELL_RUNTIME_DEV_DEPS = ["electron", "electron-builder"];

/** 从 `desktop/electron-builder.yml` 提取纯壳包显式包含的 server/packages 源码路径与 npm 依赖名。 */
export function parseShellInputsFromBuilderYml(ymlText) {
	const serverFiles = new Set();
	const packageFiles = new Set();
	const npmPackages = new Set();

	for (const match of ymlText.matchAll(/^\s*-\s*(dist\/(server|packages)\/[\w./-]+\.js)\s*$/gm)) {
		const built = match[1];
		if (!built) continue;
		if (built.startsWith("dist/server/")) {
			serverFiles.add(built.replace(/^dist\/server\//, "server/").replace(/\.js$/, ".ts"));
		} else if (built.startsWith("dist/packages/")) {
			packageFiles.add(built.replace(/^dist\//, "").replace(/\.js$/, ".ts"));
		}
	}

	const begin = ymlText.indexOf("# >>> shell-deps");
	const end = begin >= 0 ? ymlText.indexOf("# <<< shell-deps", begin) : -1;
	const depsBlock = begin >= 0 && end > begin ? ymlText.slice(begin, end) : ymlText;
	for (const match of depsBlock.matchAll(/^\s*-\s*node_modules\/([^\s*]+)\/\*\*\s*$/gm)) {
		if (match[1]) npmPackages.add(match[1]);
	}

	return { serverFiles, packageFiles, npmPackages };
}

/** 读取 `desktop/protocol-expectation.ts` 中的 `DESKTOP_KERNEL_MIN_SHELL`（`PROTOCOL_VERSION` 常规 bump 不影响纯壳）。 */
export function extractProtocolMinShell(content) {
	if (typeof content !== "string") return undefined;
	const match = content.match(/export const DESKTOP_KERNEL_MIN_SHELL[^=]*=\s*(null|\d+)\s*;/);
	if (!match) return undefined;
	return match[1] === "null" ? null : Number(match[1]);
}

function readPackageVersion(pkgJson, lockJson, name) {
	const fromLock = lockJson?.packages?.[`node_modules/${name}`]?.version;
	if (typeof fromLock === "string" && fromLock) return fromLock;
	for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
		const spec = pkgJson?.[field]?.[name];
		if (typeof spec === "string" && spec) return spec;
	}
	return null;
}

/** 比对壳相关 npm 依赖（`shell-deps` + `electron` / `electron-builder`）是否在两个版本间发生变化。 */
export function diffShellNpmDeps({ basePkg, headPkg, baseLock, headLock, shellNpmPackages }) {
	const watched = new Set([...SHELL_RUNTIME_DEV_DEPS, ...(shellNpmPackages ?? [])]);
	const diffs = [];
	for (const pkg of [...watched].sort()) {
		const from = readPackageVersion(basePkg, baseLock, pkg);
		const to = readPackageVersion(headPkg, headLock, pkg);
		if (from !== to) {
			diffs.push({ pkg, from, to });
		}
	}
	return diffs;
}

/**
 * 判定 `base..head` 的改动列表是否触及桌面壳。
 * @param {{
 *   changedFiles: string[];
 *   builderYml: string;
 *   basePkg?: Record<string, any> | null;
 *   headPkg?: Record<string, any> | null;
 *   baseLock?: Record<string, any> | null;
 *   headLock?: Record<string, any> | null;
 *   baseProtocolExpectation?: string | null;
 *   headProtocolExpectation?: string | null;
 * }} input
 */
export function detectDesktopShellChanges(input) {
	const { serverFiles, packageFiles, npmPackages } = parseShellInputsFromBuilderYml(input.builderYml);
	const reasons = [];
	let manifestTouched = false;

	for (const rawFile of input.changedFiles) {
		const file = rawFile.replace(/\\/g, "/").replace(/^\.\//, "");
		if (!file) continue;

		if (file === "package.json" || file === "package-lock.json") {
			manifestTouched = true;
			continue;
		}

		if (file === "desktop/protocol-expectation.ts") {
			// 纯壳允许全局内核向前演进；只有 KERNEL_MIN_SHELL 变化（或读不到基线内容）才需要发壳。
			const baseMin = extractProtocolMinShell(input.baseProtocolExpectation);
			const headMin = extractProtocolMinShell(input.headProtocolExpectation);
			if (baseMin === undefined || headMin === undefined || baseMin !== headMin) {
				reasons.push({
					file,
					category: "desktop",
					detail: `DESKTOP_KERNEL_MIN_SHELL: ${String(baseMin)} -> ${String(headMin)}`,
				});
			}
			continue;
		}

		if (file.startsWith("desktop/")) {
			if (file.endsWith(".md")) continue;
			reasons.push({ file, category: "desktop" });
			continue;
		}

		if (file.startsWith("browser/")) {
			if (file.endsWith(".md")) continue;
			reasons.push({ file, category: "browser" });
			continue;
		}

		if (file.startsWith("shared/")) {
			if (file.endsWith(".md")) continue;
			reasons.push({ file, category: "shared" });
			continue;
		}

		if (serverFiles.has(file) || packageFiles.has(file)) {
			reasons.push({ file, category: "shell-closure" });
			continue;
		}

		if (SHELL_TOOLING_FILES.has(file)) {
			reasons.push({ file, category: "shell-tooling" });
		}
	}

	if (manifestTouched) {
		if (!input.basePkg || !input.headPkg) {
			reasons.push({
				file: "package.json",
				category: "shell-dep",
				detail: "无法读取对比版本的 package.json，按保守策略触发壳构建",
			});
		} else {
			const depDiffs = diffShellNpmDeps({
				basePkg: input.basePkg,
				headPkg: input.headPkg,
				baseLock: input.baseLock ?? null,
				headLock: input.headLock ?? null,
				shellNpmPackages: npmPackages,
			});
			for (const diff of depDiffs) {
				reasons.push({
					file: "package-lock.json",
					category: "shell-dep",
					detail: `${diff.pkg}: ${diff.from ?? "(none)"} -> ${diff.to ?? "(removed)"}`,
				});
			}
		}
	}

	return {
		changed: reasons.length > 0,
		reasons,
	};
}

/** 从文件名、相对路径（`../v0.128.0/foo.exe`）或完整 URL 中剥出最终资产文件名（幂等）。 */
export function extractAssetFilename(rawUrl) {
	const trimmed = String(rawUrl ?? "").trim();
	if (!trimmed) return "";
	const withoutQuery = trimmed.split(/[?#]/, 1)[0] ?? trimmed;
	const parts = withoutQuery.split("/").filter(Boolean);
	return parts[parts.length - 1] ?? trimmed;
}

/**
 * 改写 `latest.yml` / `latest-mac.yml` / `latest-linux.yml` 中的产物路径。
 *
 * - `mode: "absolute"` → `https://github.com/<repo>/releases/download/<tag>/<filename>`
 *   用于 `desktop-latest` 滚动频道（GenericProvider）以及旧版 macOS 自更新（mac-updater.ts）。
 * - `mode: "relative-parent"` → `../<tag>/<filename>`
 *   用于旧版 Windows/Linux 客户端（GitHubProvider，它会把 url 拼在 `/releases/download/<currentTag>/` 下，
 *   经 `new URL` 归一化后准确落到 `/releases/download/<tag>/<filename>`）。
 *
 * @param {string} ymlText
 * @param {{ mode: "absolute" | "relative-parent"; tag: string; repo?: string; releaseNotes?: string }} options
 */
export function rewriteFeedYmlUrls(ymlText, { mode, tag, repo = DEFAULT_DESKTOP_REPO, releaseNotes = undefined }) {
	const parsed = yaml.load(ymlText);
	if (!parsed || typeof parsed !== "object") {
		throw new Error("无效的 latest*.yml 内容");
	}
	const cleanTag = String(tag ?? "").trim();
	if (!cleanTag) throw new Error("rewriteFeedYmlUrls 缺少 tag");

	const transform = (rawUrl) => {
		const filename = extractAssetFilename(rawUrl);
		if (!filename) return rawUrl;
		if (mode === "absolute") {
			return `https://github.com/${repo}/releases/download/${cleanTag}/${filename}`;
		}
		if (mode === "relative-parent") {
			return `../${cleanTag}/${filename}`;
		}
		throw new Error(`未知改写模式：${mode}`);
	};

	const next = { ...parsed };
	if (Array.isArray(parsed.files)) {
		next.files = parsed.files.map((entry) => {
			if (!entry || typeof entry !== "object") return entry;
			return {
				...entry,
				...(typeof entry.url === "string" ? { url: transform(entry.url) } : {}),
			};
		});
	}
	if (typeof parsed.path === "string" && parsed.path.trim()) {
		next.path = transform(parsed.path);
	}
	if (typeof releaseNotes === "string" && releaseNotes.trim()) {
		next.releaseNotes = releaseNotes.trim();
	}

	return yaml.dump(next, { lineWidth: -1, noRefs: true });
}
