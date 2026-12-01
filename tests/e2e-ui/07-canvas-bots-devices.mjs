import { createRunner, openBarItem, startUiSession } from "./harness.mjs";

const runner = createRunner("07-canvas-bots-devices");
const { check } = runner;

// 顶栏条目会随当前视图重排，从设备中心/画布切回对话的点击点不可靠，
// 所以每个视图各起一个干净会话，只验「能进去且渲染出来」。
const chat = await startUiSession();
if (chat.skipped) {
	console.log(`SKIP: ${chat.reason}`);
	process.exit(0);
}
try {
	const { page, base, waitReady } = chat;
	await page.goto(base);
	await waitReady();

	check("侧栏 Bot 分区存在", (await page.locator(".lp-bots-section").count()) > 0);

	check("顶栏有设备中心入口", await openBarItem(page, "host:device-center"));
	await page
		.locator(".dc-page")
		.first()
		.waitFor({ timeout: 15000 })
		.catch(() => {});
	check("设备中心页面可正常打开", (await page.locator(".dc-page").count()) > 0);

	check("全程无 pageerror（对话/设备中心）", chat.pageErrors.length === 0, chat.pageErrors.join("; "));
} finally {
	await chat.cleanup();
}

const canvas = await startUiSession();
if (!canvas.skipped) {
	try {
		const { page, base, waitReady } = canvas;
		await page.goto(base);
		await waitReady();
		check("顶栏有画布入口", await openBarItem(page, "host:canvas"));
		await page
			.locator(".canvas-studio-root")
			.first()
			.waitFor({ timeout: 25000 })
			.catch(() => {});
		check("画布视图可正常切换", (await page.locator(".canvas-studio-root").count()) > 0);
		check("全程无 pageerror（画布）", canvas.pageErrors.length === 0, canvas.pageErrors.join("; "));
	} finally {
		await canvas.cleanup();
	}
}

process.exit(runner.summary() ? 0 : 1);
