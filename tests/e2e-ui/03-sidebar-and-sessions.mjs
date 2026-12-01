import { createRunner, startUiSession } from "./harness.mjs";

const runner = createRunner("03-sidebar-and-sessions");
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

	// 1. 左侧栏与工作区项目名称可见
	const leftPanel = page.locator(".lp-panel").first();
	check("左侧栏已渲染", await leftPanel.isVisible());

	// 2. 点击新建对话按钮（普通 / 临时对话）
	const newChatBtn = page.locator(".lp-new-chat-primary").first();
	check("新建对话按钮存在", (await newChatBtn.count()) > 0);
	if ((await newChatBtn.count()) > 0) {
		await newChatBtn.click();
		await waitReady();
		check("点击新建对话后输入框仍保持可用", !(await page.locator(".inputbox textarea").isDisabled()));
	}

	// 3. Ctrl+K 打开全局搜索并输入关键字
	await page.keyboard.press("Control+k");
	const searchInput = page.locator(".gs-modal input").first();
	await searchInput.waitFor({ timeout: 5000 }).catch(() => {});
	if (await searchInput.isVisible().catch(() => false)) {
		await searchInput.fill("E2E");
		check("全局搜索弹窗可正常打开并输入", (await searchInput.inputValue()) === "E2E");
		await page.keyboard.press("Escape");
	} else {
		check("全局搜索弹窗可正常打开并输入", false, "search input not visible");
	}

	check("全程无 pageerror", session.pageErrors.length === 0, session.pageErrors.join("; "));
} finally {
	await session.cleanup();
}

process.exit(runner.summary() ? 0 : 1);
