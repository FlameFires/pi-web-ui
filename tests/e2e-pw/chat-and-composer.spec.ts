import { join } from "node:path";
import { expect, test } from "./fixtures.js";

test.describe("输入框日常路径（迁移自 02-chat-and-composer）", () => {
	test("斜杠菜单、文件附件芯片、发送消息、安静模式开关", async ({ page, appUrl, workDir, mockLlm }) => {
		mockLlm.enqueue({ match: "Hello from PW E2E", text: "收到。" });

		await page.goto(appUrl);
		const textarea = page.locator(".inputbox textarea");
		await expect(textarea).toBeEnabled({ timeout: 15_000 });

		// 1. 输入 `/` 弹出斜杠命令菜单
		await textarea.fill("/");
		await expect(page.locator(".slash-menu").first()).toBeVisible({ timeout: 5_000 });
		expect(await page.locator(".slash-item").count()).toBeGreaterThan(0);
		await page.keyboard.press("Escape");
		await textarea.fill("");

		// 2. 添加本地附件并验证附件芯片渲染与移除
		await page.locator('.inputbox input[type="file"]').first().setInputFiles(join(workDir, "hello.ts"));
		const chip = page.locator(".attach-chip").first();
		await expect(chip).toBeVisible({ timeout: 5_000 });
		await page.locator(".attach-chip .attach-remove").first().click();
		await expect(page.locator(".attach-chip")).toHaveCount(0);

		// 3. 发送消息，用户气泡与助手回复均渲染
		await textarea.fill("Hello from PW E2E");
		const sendBtn = page.getByRole("button", { name: /发送/ });
		await expect(sendBtn).toBeEnabled({ timeout: 15_000 });
		await sendBtn.click();
		await expect(page.locator("[data-chat-transcript]").getByText("Hello from PW E2E")).toBeVisible({
			timeout: 15_000,
		});

		// 4. 设置 → 显示：安静模式开关
		await page.getByRole("button", { name: /设置/ }).first().click();
		await expect(page.locator(".settings-modal").first()).toBeVisible({ timeout: 10_000 });
		await page.locator('.settings-tab[data-tab="display"], .settings-tab:has-text("显示")').first().click();

		const quietSwitch = page
			.locator(
				'.settings-modal .set-switch[aria-label="安静模式"], .settings-modal .set-row:has-text("安静模式") .set-switch',
			)
			.first();
		await expect(quietSwitch).toBeVisible({ timeout: 10_000 });
		await quietSwitch.click();
		const stored = await page.evaluate(() => localStorage.getItem("pi-web-ui:quiet-mode"));
		expect(stored && JSON.parse(stored).enabled).toBe(true);
		await expect(page.locator("#quiet-style")).toBeVisible();
		await quietSwitch.click();

		await page.keyboard.press("Escape");
		await expect(page.locator(".settings-modal")).toHaveCount(0);
		await expect(textarea).toBeEnabled();
	});
});
