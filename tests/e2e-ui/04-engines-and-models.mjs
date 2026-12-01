import { createRunner, pickModel, startUiSession } from "./harness.mjs";

const runner = createRunner("04-engines-and-models");
const session = await startUiSession();

if (session.skipped) {
	console.log(`SKIP: ${session.reason}`);
	process.exit(0);
}

try {
	const { page, base, waitReady } = session;
	const { check } = runner;

	await page.goto(base);
	await waitReady();

	// 1. 打开引擎选择器，验证支持 Pi/Claude/Codex 且已彻底移除 DSH
	const engineBtn = page.locator(".engine-picker-btn").first();
	await engineBtn.waitFor({ timeout: 10000 });
	await engineBtn.click();
	const menu = page.locator(".engine-picker-menu").first();
	await menu.waitFor({ timeout: 10000 });

	// 引擎名的名字段在 name === badge 时被省掉（只留徽标），所以整行文本一起判
	const itemTexts = await page.locator(".engine-picker-item").allInnerTexts();
	const joined = itemTexts.join("\n");
	check("引擎列表包含 Pi", /\bPI\b/.test(joined), joined);
	check("引擎列表包含 Claude Code", /\bCLAUDE\b/.test(joined), joined);
	check("引擎列表包含 Codex", /\bCODEX\b/.test(joined), joined);
	check("引擎列表不再包含 DSH", !/DSH/i.test(joined), joined);
	await page.keyboard.press("Escape");

	// 2. 验证模型选择器可用（未选模型时发送按钮永远 disabled）
	check("模型选择器可选中 FastFail", await pickModel(page));

	// 3. Pi 引擎下不再渲染 DSH 预设条
	check("Pi 引擎下不渲染 DSH 预设条", (await page.locator(".dsh-presetbar").count()) === 0);

	check("全程无 pageerror", session.pageErrors.length === 0, session.pageErrors.join("; "));
} finally {
	await session.cleanup();
}

process.exit(runner.summary() ? 0 : 1);
