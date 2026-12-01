import { createRunner, startUiSession } from "./harness.mjs";

const runner = createRunner("05-settings-and-extensions");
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

	// 1. 打开设置弹窗
	const settingsBtn = page
		.locator("[data-slot-id='host:settings'], .topbar-settings-btn, button[title*='设置'], button[title*='Settings']")
		.first();
	await settingsBtn.click();
	const modal = page.locator(".settings-modal, .modal").first();
	await modal.waitFor({ timeout: 10000 });
	check("设置弹窗正常打开", await modal.isVisible());

	// 2. 验证不存在 DSH 专属设置页签
	const railText = await page.locator(".settings-rail, .settings-nav").first().innerText();
	check("设置导航中无 DSH 专属页签", !/\bDSH\b/i.test(railText), railText);

	// 3. 依次点击核心页签，确认均可无报错渲染
	const tabButtons = page.locator(".settings-tab");
	const tabCount = await tabButtons.count();
	check("设置页签数量正常（>= 8）", tabCount >= 8, `count=${tabCount}`);
	for (let i = 0; i < Math.min(tabCount, 12); i++) {
		await tabButtons.nth(i).click();
		await page.waitForTimeout(80);
	}
	check("遍历设置页签后弹窗仍正常显示", await modal.isVisible());

	// 4. 关闭设置弹窗
	await page.keyboard.press("Escape");
	check("全程无 pageerror", session.pageErrors.length === 0, session.pageErrors.join("; "));
} finally {
	await session.cleanup();
}

process.exit(runner.summary() ? 0 : 1);
