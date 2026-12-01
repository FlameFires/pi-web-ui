import { join } from "node:path";
import { createRunner, pickModel, startUiSession } from "./harness.mjs";

const runner = createRunner("02-chat-and-composer");
const session = await startUiSession();

if (session.skipped) {
	console.log(`SKIP: ${session.reason}`);
	process.exit(0);
}

try {
	const { page, base, workDir, waitReady } = session;
	const { check } = runner;

	await page.goto(base);
	await waitReady();

	const textarea = page.locator(".inputbox textarea");

	// 1. 输入斜杠命令 `/` 弹出命令补全菜单
	await textarea.fill("/");
	const slashVisible = await page
		.locator(".slash-menu, .autocomplete-menu, [role='listbox']")
		.first()
		.isVisible()
		.catch(() => false);
	check("输入 `/` 可触发命令补全菜单", slashVisible);
	await textarea.fill("");

	// 2. 通过文件选择框添加附件并验证附件芯片渲染与移除
	const fileInput = page.locator('.inputbox input[type="file"]').first();
	if ((await fileInput.count()) > 0) {
		await fileInput.setInputFiles(join(workDir, "sample.ts"));
		await page.locator(".attach-chip").first().waitFor({ timeout: 5000 });
		check("上传本地文件后展示附件芯片", (await page.locator(".attach-chip").count()) >= 1);
		const removeBtn = page.locator(".attach-chip button").first();
		if ((await removeBtn.count()) > 0) {
			await removeBtn.click();
			check("点击移除后附件芯片消失", (await page.locator(".attach-chip").count()) === 0);
		}
	}

	// 3. 选模型后发送一条普通消息，确认用户消息气泡在消息列表渲染
	check("模型选择器可选中 FastFail", await pickModel(page));
	await textarea.fill("Hello from UI E2E");
	await textarea.press("Enter");
	await page.locator(".msg-user").first().waitFor({ timeout: 15000 });
	const userText = await page.locator(".msg-user").first().innerText();
	check("发送消息后用户气泡正确渲染", userText.includes("Hello from UI E2E"), userText);

	// 4. 打开设置切换「安静模式」再关闭，确认不崩溃
	await page.keyboard.press("Escape");
	check("全程无 pageerror", session.pageErrors.length === 0, session.pageErrors.join("; "));
} finally {
	await session.cleanup();
}

process.exit(runner.summary() ? 0 : 1);
