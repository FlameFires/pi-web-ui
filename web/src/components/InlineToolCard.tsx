import type { ReactNode } from "react";

export interface InlineToolResultLike {
	details?: unknown;
	content?: unknown;
	isError?: boolean;
}

const CONTINUE_EVENT = "pi-web-ui:inline-tool-continue";
export const INLINE_TOOL_CONTINUE_PREFIX = "<inline-tool-continue>";

export function formatInlineToolContinuePrompt(text: string): string {
	return `${INLINE_TOOL_CONTINUE_PREFIX}${text}</inline-tool-continue>`;
}

/** 识别由阻塞型正文卡片发出的静默续接消息（前端隐藏用户气泡，模型正常接收并续接）。 */
export function isInlineToolContinueMessage(m: { role?: string; customType?: string; content?: unknown }): boolean {
	if (m.customType || m.role !== "user" || !Array.isArray(m.content)) return false;
	const first = m.content.find((b) => b && typeof b === "object" && (b as { type?: unknown }).type === "text") as
		{ text?: unknown } | undefined;
	return typeof first?.text === "string" && first.text.trimStart().startsWith(INLINE_TOOL_CONTINUE_PREFIX);
}

/**
 * 阻塞型（停止对话 → 用户交互 → 续接对话）正文卡片完成交互后，
 * 通知当前对话静默续接下一轮，前端不渲染用户气泡，兼容所有引擎（含 MCP）。
 */
export function requestInlineToolContinue(text: string): void {
	if (typeof window === "undefined" || !text.trim()) return;
	window.dispatchEvent(
		new CustomEvent<{ text: string }>(CONTINUE_EVENT, {
			detail: { text: formatInlineToolContinuePrompt(text) },
		}),
	);
}

export function subscribeInlineToolContinue(handler: (text: string) => void): () => void {
	const listener = (event: Event) => {
		const text = (event as CustomEvent<{ text?: unknown }>).detail?.text;
		if (typeof text === "string" && text.trim()) handler(text);
	};
	window.addEventListener(CONTINUE_EVENT, listener);
	return () => window.removeEventListener(CONTINUE_EVENT, listener);
}

/** 从工具返回的 content 块数组中提取文本，兼容 MCP 等仅返回 content[].text 的引擎。 */
export function extractInlineToolResultText(content: unknown): string | undefined {
	if (!Array.isArray(content)) return undefined;
	for (const item of content) {
		if (!item || typeof item !== "object") continue;
		const block = item as { type?: unknown; text?: unknown };
		if (block.type === "text" && typeof block.text === "string" && block.text.trim()) {
			return block.text;
		}
	}
	return undefined;
}

/**
 * 通用正文交互卡片数据解析器：
 * - 工具失败（`result.isError` / `statusIsError`）时一律返回 `null`，避免渲染无效表单；
 * - 工具已结束（`result !== undefined`）时优先解析 `result.details`，若引擎（如 MCP）未透传 details 则回退解析 `result.content` 文本；
 * - 工具仍在执行中（`result === undefined`）时允许从 `liveText` 或入参 `argumentsText` 解析预览。
 */
export function resolveInlineToolResult<T>({
	argumentsText,
	result,
	liveText,
	statusIsError,
	parseDetail,
	parseDetailText,
	parseArgs,
}: {
	argumentsText?: string;
	result?: InlineToolResultLike;
	liveText?: string;
	statusIsError?: boolean;
	parseDetail: (details: unknown) => T | null;
	parseDetailText: (text: string | undefined) => T | null;
	parseArgs: (argumentsText: string | undefined) => T | null;
}): T | null {
	if (result?.isError || statusIsError) return null;
	if (result !== undefined) {
		return parseDetail(result.details) ?? parseDetailText(extractInlineToolResultText(result.content));
	}
	return parseDetailText(liveText) ?? parseArgs(argumentsText);
}

export interface InlineToolCardProps {
	className?: string;
	/**
	 * 卡片交互模式：
	 * - `true`（阻塞模式）：工具先结束当前回合（停止对话），卡片等待用户交互后通过 `requestInlineToolContinue` 续接对话；
	 * - `false`（非阻塞模式，默认）：仅展示结果内容，不需要交互等待或续接对话。
	 */
	blocking?: boolean;
	settled?: boolean;
	icon?: ReactNode;
	iconClassName?: string;
	title: ReactNode;
	badge?: ReactNode;
	badgeClassName?: string;
	subtitle?: ReactNode;
	error?: string;
	actions?: ReactNode;
	children?: ReactNode;
}

/**
 * 正文交互卡片通用外壳（统一支持阻塞续接与非阻塞纯展示两种模式）。
 */
export function InlineToolCard({
	className,
	blocking = false,
	settled = false,
	icon,
	iconClassName,
	title,
	badge,
	badgeClassName,
	subtitle,
	error,
	actions,
	children,
}: InlineToolCardProps) {
	const rootClass = ["bot-draft-inline", settled ? "is-settled" : "", className ?? ""].filter(Boolean).join(" ");
	return (
		<div className={rootClass} data-blocking={blocking ? "true" : "false"}>
			<div className="bot-draft-inline-head">
				<div className="bot-draft-inline-title">
					{icon && (
						<span
							className={iconClassName ? `bot-draft-inline-icon ${iconClassName}` : "bot-draft-inline-icon"}
							aria-hidden="true"
						>
							{icon}
						</span>
					)}
					<strong>{title}</strong>
				</div>
				{badge && <span className={badgeClassName ?? "lp-bot-draft-badge"}>{badge}</span>}
			</div>
			{subtitle && <p className="bot-draft-inline-sub">{subtitle}</p>}
			{children}
			{error && (
				<div className="lp-bot-drafts-error" role="alert">
					<span>{error}</span>
				</div>
			)}
			{actions && <div className="bot-draft-inline-actions">{actions}</div>}
		</div>
	);
}
