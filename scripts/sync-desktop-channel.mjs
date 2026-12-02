#!/usr/bin/env node
/**
 * 同步桌面壳更新频道（`desktop-latest`）与旧客户端兼容元数据。
 *
 * 两种模式：
 * 1. `publish --tag vX.Y.Z [--repo owner/repo]`
 *    在三平台桌面安装包已附到 `vX.Y.Z` Release 后运行：
 *    从 `vX.Y.Z` 下载 `latest.yml` / `latest-mac.yml` / `latest-linux.yml`，
 *    把其中的产物路径改写为指向 `vX.Y.Z` 的绝对下载 URL，连同 `desktop-release.json`
 *    上传到滚动的 `desktop-latest` Release（`--latest=false`，不抢占仓库 Latest 徽章）。
 *
 * 2. `carry-forward --tag vX.Y.Z --from vA.B.C [--repo owner/repo]`
 *    在桌面壳无变化、跳过三平台构建时运行：
 *    从 `vA.B.C`（上次实际构建桌面的 Release）取出 `latest*.yml`：
 *    - 保持 `version: A.B.C` 不变（绝不触发假更新）；
 *    - `latest.yml` / `latest-linux.yml` 改写为 `../vA.B.C/<file>`（旧 Windows/Linux GitHubProvider 兼容）；
 *    - `latest-mac.yml` 改写为指向 `vA.B.C` 的绝对 URL（旧 macOS mac-updater 兼容）；
 *    - 附带 `desktop-reused.json` 一并上传到 `vX.Y.Z`；
 *    - 若 `desktop-latest` 尚未初始化，顺手以 `vA.B.C` 初始化一次（不覆盖已存在的更新版本）。
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
	DEFAULT_DESKTOP_REPO,
	DESKTOP_CHANNEL_META,
	DESKTOP_CHANNEL_TAG,
	DESKTOP_REUSED_META,
	rewriteFeedYmlUrls,
} from "./lib/desktop-shell-release.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FEED_FILES = ["latest.yml", "latest-mac.yml", "latest-linux.yml"];

function parseArgs(argv) {
	const [command, ...rest] = argv;
	const opts = {
		command,
		tag: null,
		from: null,
		repo: process.env.GITHUB_REPOSITORY || DEFAULT_DESKTOP_REPO,
		sha: process.env.GITHUB_SHA || "",
	};
	for (let i = 0; i < rest.length; i++) {
		const arg = rest[i];
		if (arg === "--tag") opts.tag = rest[++i] ?? null;
		else if (arg === "--from") opts.from = rest[++i] ?? null;
		else if (arg === "--repo") opts.repo = rest[++i] ?? opts.repo;
		else if (arg === "--sha") opts.sha = rest[++i] ?? opts.sha;
	}
	return opts;
}

function gh(args, { allowFail = false } = {}) {
	const res = spawnSync("gh", args, { cwd: repoRoot, encoding: "utf8" });
	if (res.status !== 0 && !allowFail) {
		throw new Error(`gh ${args.join(" ")} 失败：${(res.stderr || res.stdout || "").trim()}`);
	}
	return res;
}

function waitForRelease(tag, maxAttempts = 36) {
	for (let i = 0; i < maxAttempts; i++) {
		if (gh(["release", "view", tag], { allowFail: true }).status === 0) return;
		console.log(`waiting for release ${tag} …`);
		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000);
	}
	gh(["release", "view", tag]);
}

function resolveCommitTarget(tagForTarget) {
	const res = spawnSync("git", ["rev-parse", "--verify", "--quiet", `${tagForTarget}^{commit}`], {
		cwd: repoRoot,
		encoding: "utf8",
	});
	const sha = (res.stdout ?? "").trim();
	return res.status === 0 && sha ? sha : "main";
}

function ensureChannelRelease(tagForTarget, repo) {
	const exists = gh(["release", "view", DESKTOP_CHANNEL_TAG], { allowFail: true }).status === 0;
	const notes = [
		"Keel 桌面壳滚动更新频道（由 CI 自动维护，请勿手动删除）。",
		"",
		`当前桌面壳版本归属：[\`${tagForTarget}\`](https://github.com/${repo}/releases/tag/${tagForTarget})`,
		"",
		"> 仅用于客户端自动更新检索元数据；完整安装包位于对应版本 Release。",
	].join("\n");
	if (!exists) {
		gh([
			"release",
			"create",
			DESKTOP_CHANNEL_TAG,
			"--title",
			"Desktop Shell Update Channel",
			"--notes",
			notes,
			"--latest=false",
			"--target",
			resolveCommitTarget(tagForTarget),
		]);
	} else {
		gh(["release", "edit", DESKTOP_CHANNEL_TAG, "--notes", notes, "--latest=false"]);
	}
}

function readReleaseNotesSnippet(tag) {
	const res = gh(["release", "view", tag, "--json", "body", "--jq", ".body"], { allowFail: true });
	if (res.status !== 0) return "";
	const body = (res.stdout ?? "").trim();
	// 限制写入 latest*.yml 的说明体积，避免拉取元数据过重（与 desktop/updater.ts 的单段 3000 字上限一致）
	return body.length > 3000 ? `${body.slice(0, 2999)}…` : body;
}

function downloadFeedFiles(tag, dir) {
	const downloaded = [];
	for (const file of FEED_FILES) {
		const res = gh(["release", "download", tag, "--pattern", file, "--dir", dir, "--clobber"], {
			allowFail: true,
		});
		if (res.status === 0 && existsSync(join(dir, file))) {
			downloaded.push(file);
		}
	}
	return downloaded;
}

function publishChannel({ tag, repo, sha }) {
	if (!tag) throw new Error("publish 模式必须传 --tag");
	waitForRelease(tag);
	const workDir = mkdtempSync(join(tmpdir(), "keel-desktop-publish-"));
	try {
		const rawDir = join(workDir, "raw");
		const outDir = join(workDir, "out");
		mkdirSync(rawDir, { recursive: true });
		mkdirSync(outDir, { recursive: true });

		const files = downloadFeedFiles(tag, rawDir);
		if (files.length === 0) {
			throw new Error(`Release ${tag} 中未找到任何 latest*.yml，无法同步 ${DESKTOP_CHANNEL_TAG}`);
		}
		const releaseNotes = readReleaseNotesSnippet(tag);
		const uploadPaths = [];
		for (const file of files) {
			const original = readFileSync(join(rawDir, file), "utf8");
			const rewritten = rewriteFeedYmlUrls(original, {
				mode: "absolute",
				tag,
				repo,
				releaseNotes,
			});
			const outPath = join(outDir, file);
			writeFileSync(outPath, rewritten, "utf8");
			uploadPaths.push(outPath);
		}

		const metaPath = join(outDir, DESKTOP_CHANNEL_META);
		const version = tag.replace(/^v/, "");
		writeFileSync(
			metaPath,
			`${JSON.stringify(
				{
					schemaVersion: 1,
					version,
					tag,
					sha,
					files,
					publishedAt: new Date().toISOString(),
				},
				null,
				2,
			)}\n`,
			"utf8",
		);
		uploadPaths.push(metaPath);

		ensureChannelRelease(tag, repo);
		gh(["release", "upload", DESKTOP_CHANNEL_TAG, ...uploadPaths, "--clobber"]);
		console.log(`✓ 已同步桌面更新频道 ${DESKTOP_CHANNEL_TAG} → ${tag}（${files.join(", ")}）`);
	} finally {
		rmSync(workDir, { recursive: true, force: true });
	}
}

function carryForward({ tag, from, repo }) {
	if (!tag || !from) throw new Error("carry-forward 模式必须传 --tag 与 --from");
	waitForRelease(tag);
	const workDir = mkdtempSync(join(tmpdir(), "keel-desktop-carry-"));
	try {
		const rawDir = join(workDir, "raw");
		const outDir = join(workDir, "out");
		mkdirSync(rawDir, { recursive: true });
		mkdirSync(outDir, { recursive: true });

		const files = downloadFeedFiles(from, rawDir);
		if (files.length === 0) {
			throw new Error(`基线 Release ${from} 中未找到任何 latest*.yml，无法回填兼容元数据`);
		}

		const uploadPaths = [];
		for (const file of files) {
			const original = readFileSync(join(rawDir, file), "utf8");
			// Windows/Linux 旧壳是 GitHubProvider，必须用相对父目录 `../<from>/<file>`；
			// macOS 旧壳（mac-updater.ts）原生支持绝对 URL，用绝对地址避免 /releases/latest/download/.. 问题。
			const mode = file === "latest-mac.yml" ? "absolute" : "relative-parent";
			const rewritten = rewriteFeedYmlUrls(original, {
				mode,
				tag: from,
				repo,
			});
			const outPath = join(outDir, file);
			writeFileSync(outPath, rewritten, "utf8");
			uploadPaths.push(outPath);
		}

		const reusedPath = join(outDir, DESKTOP_REUSED_META);
		writeFileSync(
			reusedPath,
			`${JSON.stringify(
				{
					schemaVersion: 1,
					releaseTag: tag,
					reusedFromTag: from,
					desktopVersion: from.replace(/^v/, ""),
					files,
					updatedAt: new Date().toISOString(),
				},
				null,
				2,
			)}\n`,
			"utf8",
		);
		uploadPaths.push(reusedPath);

		gh(["release", "upload", tag, ...uploadPaths, "--clobber"]);
		console.log(`✓ 桌面壳无变化：已将 ${from} 的兼容元数据（${files.join(", ")}）挂载到 ${tag}`);

		// 首次过渡自举：若滚动频道 desktop-latest 还不存在，顺手以基线 Release 初始化它
		if (gh(["release", "view", DESKTOP_CHANNEL_TAG], { allowFail: true }).status !== 0) {
			console.log(`ℹ 首次初始化桌面更新频道 ${DESKTOP_CHANNEL_TAG} → ${from}`);
			publishChannel({ tag: from, repo, sha: "" });
		}
	} finally {
		rmSync(workDir, { recursive: true, force: true });
	}
}

const opts = parseArgs(process.argv.slice(2));
if (opts.command === "publish") {
	publishChannel(opts);
} else if (opts.command === "carry-forward") {
	carryForward(opts);
} else {
	console.error("用法：node scripts/sync-desktop-channel.mjs <publish|carry-forward> --tag <vX.Y.Z> [--from <vA.B.C>]");
	process.exit(1);
}
