#!/usr/bin/env node
/**
 * 检测两个版本之间「桌面壳」是否发生实质变化，用于决定是否需要重打三平台桌面安装包。
 *
 * 用法：
 *   node scripts/check-desktop-changed.mjs --base v0.128.0 --head HEAD
 *   node scripts/check-desktop-changed.mjs --tag v0.129.0 --github-output "$GITHUB_OUTPUT"
 *   node scripts/check-desktop-changed.mjs --force
 */
import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
	DESKTOP_CHANNEL_META,
	DESKTOP_CHANNEL_TAG,
	DESKTOP_REUSED_META,
	detectDesktopShellChanges,
} from "./lib/desktop-shell-release.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function parseArgs(argv) {
	const opts = {
		base: null,
		head: "HEAD",
		tag: null,
		githubOutput: null,
		json: false,
		force: false,
	};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--base") opts.base = argv[++i] ?? null;
		else if (arg === "--head") opts.head = argv[++i] ?? "HEAD";
		else if (arg === "--tag") opts.tag = argv[++i] ?? null;
		else if (arg === "--github-output") opts.githubOutput = argv[++i] ?? null;
		else if (arg === "--json") opts.json = true;
		else if (arg === "--force") opts.force = true;
	}
	return opts;
}

function runCmd(command, args) {
	return spawnSync(command, args, { cwd: repoRoot, encoding: "utf8" });
}

function gitShow(ref, relPath) {
	const res = runCmd("git", ["show", `${ref}:${relPath}`]);
	if (res.status !== 0) return null;
	return res.stdout;
}

function gitRefExists(ref) {
	if (!ref) return false;
	return runCmd("git", ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).status === 0;
}

function parseJsonSafe(raw) {
	if (!raw) return null;
	try {
		return JSON.parse(raw);
	} catch {
		return null;
	}
}

/**
 * 查找「上一次真正发布过桌面安装包」的 tag（跳过已经复用旧壳的 Release 与当前 tag 自身）。
 * 优先读 `desktop-latest` 的 `desktop-release.json`，读不到再扫描最近的 GitHub Releases。
 */
function findLastDesktopReleaseTag(excludeTag) {
	// 1) 优先从 desktop-latest 的元数据资产读取
	const metaRes = runCmd("gh", [
		"release",
		"download",
		DESKTOP_CHANNEL_TAG,
		"--pattern",
		DESKTOP_CHANNEL_META,
		"--output",
		"-",
	]);
	if (metaRes.status === 0 && metaRes.stdout.trim()) {
		const meta = parseJsonSafe(metaRes.stdout);
		if (typeof meta?.tag === "string" && meta.tag && meta.tag !== excludeTag && gitRefExists(meta.tag)) {
			return meta.tag;
		}
	}

	// 2) 回退：扫描最近的 Release，找到第一个带 setup.exe 且非 desktop-reused 的 v* Release
	const listRes = runCmd("gh", [
		"api",
		"repos/{owner}/{repo}/releases?per_page=30",
		"--jq",
		`.[] | select(.draft == false and (.tag_name | startswith("v"))) | {tag: .tag_name, assets: [.assets[].name]}`,
	]);
	if (listRes.status === 0 && listRes.stdout.trim()) {
		for (const line of listRes.stdout.split("\n")) {
			const entry = parseJsonSafe(line.trim());
			if (!entry || typeof entry.tag !== "string") continue;
			if (entry.tag === excludeTag) continue;
			const assets = Array.isArray(entry.assets) ? entry.assets : [];
			const hasInstaller = assets.some((n) => typeof n === "string" && n.endsWith("setup.exe"));
			const isReused = assets.includes(DESKTOP_REUSED_META);
			if (hasInstaller && !isReused && gitRefExists(entry.tag)) {
				return entry.tag;
			}
		}
	}

	return null;
}

function writeGithubOutput(outputPath, values) {
	if (!outputPath) return;
	const lines = Object.entries(values).map(([k, v]) => `${k}=${String(v ?? "")}`);
	appendFileSync(outputPath, `${lines.join("\n")}\n`, "utf8");
}

function main() {
	const opts = parseArgs(process.argv.slice(2));
	const headRef = opts.tag && gitRefExists(opts.tag) ? opts.tag : opts.head;
	const baseTag = opts.base ?? findLastDesktopReleaseTag(opts.tag);

	let result;
	if (opts.force) {
		result = {
			shouldBuild: true,
			baseTag: baseTag ?? "",
			reason: "forced",
			reasons: [{ file: "(manual)", category: "forced", detail: "手动强制触发桌面构建" }],
		};
	} else if (!baseTag || !gitRefExists(baseTag)) {
		result = {
			shouldBuild: true,
			baseTag: baseTag ?? "",
			reason: "no-baseline",
			reasons: [{ file: "(baseline)", category: "no-baseline", detail: "未找到历史桌面发布基线，执行完整构建" }],
		};
	} else {
		const diffRes = runCmd("git", ["diff", "--name-only", `${baseTag}..${headRef}`]);
		if (diffRes.status !== 0) {
			console.error(`✖ git diff ${baseTag}..${headRef} 失败：${(diffRes.stderr || diffRes.stdout).trim()}`);
			process.exit(1);
		}
		const changedFiles = diffRes.stdout
			.split("\n")
			.map((s) => s.trim())
			.filter(Boolean);
		const builderYml =
			gitShow(headRef, "desktop/electron-builder.yml") ??
			readFileSync(join(repoRoot, "desktop/electron-builder.yml"), "utf8");
		const basePkg = parseJsonSafe(gitShow(baseTag, "package.json"));
		const headPkg = parseJsonSafe(gitShow(headRef, "package.json"));
		const baseLock = parseJsonSafe(gitShow(baseTag, "package-lock.json"));
		const headLock = parseJsonSafe(gitShow(headRef, "package-lock.json"));
		const baseProtocolExpectation = gitShow(baseTag, "desktop/protocol-expectation.ts");
		const headProtocolExpectation = gitShow(headRef, "desktop/protocol-expectation.ts");

		const detection = detectDesktopShellChanges({
			changedFiles,
			builderYml,
			basePkg,
			headPkg,
			baseLock,
			headLock,
			baseProtocolExpectation,
			headProtocolExpectation,
		});
		result = {
			shouldBuild: detection.changed,
			baseTag,
			reason: detection.changed ? "shell-changed" : "shell-unchanged",
			reasons: detection.reasons,
		};
	}

	writeGithubOutput(opts.githubOutput, {
		should_build: result.shouldBuild ? "true" : "false",
		base_tag: result.baseTag,
		reason: result.reason,
	});

	if (opts.json) {
		console.log(JSON.stringify(result, null, 2));
		return;
	}

	if (result.shouldBuild) {
		console.log(`▶ 需要构建桌面壳（原因：${result.reason}，对比基线：${result.baseTag || "无"}）`);
		for (const item of result.reasons.slice(0, 20)) {
			console.log(`  - [${item.category}] ${item.file}${item.detail ? ` (${item.detail})` : ""}`);
		}
		if (result.reasons.length > 20) {
			console.log(`  ... 共 ${result.reasons.length} 处桌面壳相关改动`);
		}
	} else {
		console.log(`✓ 桌面壳无变化（对比上次桌面发布 ${result.baseTag} → ${headRef}），跳过三平台桌面安装包构建`);
	}
}

main();
