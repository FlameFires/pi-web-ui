import { createRunner, startUiSession } from "./harness.mjs";

const runner = createRunner("06-workspace-right-panel");
const session = await startUiSession({ initGit: true });

if (session.skipped) {
	console.log(`SKIP: ${session.reason}`);
	process.exit(0);
}

try {
	const { page, base, waitReady } = session;
	const { check } = runner;

	await page.goto(base);
	await waitReady();

	// 1. 右侧工作区面板（文件树）列出工作区文件，点开文件看预览
	const sampleRow = page.locator(".panel-right .file-item.file").filter({ hasText: "sample.ts" }).first();
	await sampleRow.waitFor({ timeout: 15000 }).catch(() => {});
	check("右侧文件树列出工作区文件", (await sampleRow.count()) > 0);

	if ((await sampleRow.count()) > 0) {
		await sampleRow.locator(".file-name").first().click();
		const overlay = page.locator(".fp-overlay").first();
		await overlay.waitFor({ timeout: 10000 }).catch(() => {});
		check("点击文件树文件打开预览", (await overlay.count()) > 0);
		if ((await overlay.count()) > 0) {
			check("预览标题为所点文件", (await page.locator(".fp-name").first().innerText()) === "sample.ts");
			const code = await page
				.locator(".fp-code-text")
				.first()
				.innerText()
				.catch(() => "");
			check("预览展示文件正文", code.includes("42"), code.slice(0, 80));
			await page.locator(".fp-close").first().click();
			await overlay.waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
		}
	}

	// 2. 切换至 Git（SCM）标签（图标标签只带 title，没有文本）
	const gitTab = page.locator('.panel-right .slot-tab[title*="Git"]').first();
	check("右栏存在 Git 标签", (await gitTab.count()) > 0);
	if ((await gitTab.count()) > 0) {
		await gitTab.click();
		await page.waitForTimeout(600);
		check("SCM Git 面板可正常打开", (await page.locator(".scm-view").count()) > 0);
	}

	// 3. 打开内置终端面板
	const termBtn = page.locator('[data-ui-id="host:terminal"]:visible').first();
	if ((await termBtn.count()) > 0) {
		await termBtn.click();
		await page.waitForTimeout(800);
		check("内置终端面板可正常打开", (await page.locator(".xterm").count()) > 0);
	}

	check("全程无 pageerror", session.pageErrors.length === 0, session.pageErrors.join("; "));
} finally {
	await session.cleanup();
}

process.exit(runner.summary() ? 0 : 1);
