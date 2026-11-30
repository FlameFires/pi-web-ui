import type { PageCallFn } from "./page.js";

/**
 * 工具定义归宿主的那些工具（内核不 import 宿主叶子，只负责「挂给哪个对话」）。
 *
 * 为什么要有这一支端口：`present_files` / `skill` / `schedule` 的实现都在宿主
 * （落盘、磁盘技能发现、调度存储），内核既不能 import 也不能复制判定。所以形状归宿主，
 * 内核只把工具定义塞进会话工具表，交给同一套模式门控与审批。
 *
 * 缺省 = 能力未接：对应工具**不注册**（设置里开关开着也无处可开，绝不留空壳）。
 */
export interface HostToolMountContext {
	clientId: string;
	cwd: string;
	conversationId: string;
	/** 执行时再读：转录文件可能在开会话之后才分配（`undefined` = 还没落盘）。 */
	sessionFile?(): string | undefined;
	lang(): string;
}

/** 内核交给宿主的两件：当前上下文体量（给工具判断）与「登记一次压缩」的回调。 */
export interface ManualCompactionSink {
	stats(): { messageCount: number; estimatedTokens: number };
	enqueue(request: {
		instructions: string;
		focus: string;
		keepRecentTokens?: number;
		summary?: string;
	}): void;
}

export interface HostToolPorts {
	/** 定时任务（宿主叶子 `server/schedule-agent-tool.ts`）。 */
	schedule?(ctx: HostToolMountContext): unknown;
	/** 把文件/图片呈现给用户（宿主叶子 `server/present-files-tool.ts`）。 */
	presentFiles?(ctx: HostToolMountContext): unknown;
	/** 按名加载技能（宿主叶子 `server/skill-tool.ts`；目录来自磁盘发现 + 设置里的禁用名单）。 */
	skill?(ctx: HostToolMountContext): unknown;
	/** 页内注入脚本（宿主叶子 `server/browser-script-tool.ts`）；与 `browser_page` 共用同一支 pageCall。 */
	browserScript?(ctx: HostToolMountContext, pageCall: PageCallFn): unknown;
	/** 改浏览器自己的新标签页 / 主题（宿主叶子 `server/browser-design-tool.ts`）。 */
	browserDesign?(ctx: HostToolMountContext, pageCall: PageCallFn): unknown;
	/** 并行认领表（宿主叶子 `server/claim-files-tool.ts`；认领表实例是全局单源）。 */
	claimFiles?(ctx: HostToolMountContext & { title: string }): unknown;
	/** 画布流水线编辑（宿主叶子 `server/canvas/canvas-agent-tool.ts`；只读 dataDir + cwd）。 */
	canvas?(ctx: HostToolMountContext): unknown;
	/**
	 * 模型主动压缩（宿主叶子 `server/compact-context-tool.ts`）：指令文本归宿主，
	 * 排队与执行归内核（`app/manual-compaction.ts`），所以宿主只把请求交回来。
	 */
	compactContext?(ctx: HostToolMountContext, sink: ManualCompactionSink): unknown;
}
