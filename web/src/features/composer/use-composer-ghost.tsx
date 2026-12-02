import { useCallback, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { useT } from "../../i18n";
import type { UiMessage } from "../../types";
import { useComposerComplete } from "./use-composer-complete";

/**
 * 输入框「幽灵补全」的整块接线：补全请求（`useComposerComplete`）、覆盖层渲染、
 * 键盘接管与滚动同步。
 *
 * 为什么单独成一个 hook：`ChatInput.tsx` 是存量巨型文件，行数棘轮只许降
 * （`tests/unit/frontend-arch-guard.test.ts`）。补全是自带状态 + 自带渲染 + 自带按键
 * 的一整块能力，粘在输入框里只会让那份组件继续长；挪到这里它自己是一个闭环。
 */
export interface ComposerGhostOptions {
	enabled: boolean;
	minChars: number;
	autoContinue: boolean;
	connected: boolean;
	text: string;
	taRef: RefObject<HTMLTextAreaElement | null>;
	/** 补全菜单开着时不打扰（用户正在选命令）。 */
	menuOpen: boolean;
	messages: UiMessage[];
	cwd?: string;
	attachments: ReadonlyArray<{ name?: string; path?: string }>;
	/** 当前模型，作为补全请求的兜底模型（`provider/id`）。 */
	model?: { provider?: string; id?: string } | null;
	/** 接受补全后的落点：写回输入框文本（含草稿记录与光标归位）。 */
	applyText: (next: string) => void;
}

export interface ComposerGhost {
	mirrorRef: RefObject<HTMLDivElement | null>;
	/** 覆盖层：幽灵文本镜像 + 接受按钮 / 生成中 / 失败提示（放进输入框外层容器）。 */
	overlay: ReactNode;
	onScroll: (e: { currentTarget: HTMLTextAreaElement }) => void;
	onCompositionStart: () => void;
	onCompositionEnd: () => void;
	/** 命中补全按键（Tab / Alt+→ / Esc）时返回 true（已 `preventDefault`）。 */
	handleKeyDown: (e: {
		key: string;
		shiftKey: boolean;
		ctrlKey: boolean;
		metaKey: boolean;
		altKey: boolean;
		preventDefault: () => void;
	}) => boolean;
}

export function useComposerGhost({
	enabled,
	minChars,
	autoContinue,
	connected,
	text,
	taRef,
	menuOpen,
	messages,
	cwd,
	attachments,
	model,
	applyText,
}: ComposerGhostOptions): ComposerGhost {
	const t = useT();
	const mirrorRef = useRef<HTMLDivElement>(null);
	const [composing, setComposing] = useState(false);
	const attachmentNames = useMemo(() => attachments.map((a) => a.name || a.path || "").filter(Boolean), [attachments]);
	const fallbackModel = model?.provider && model?.id ? `${model.provider}/${model.id}` : undefined;

	const { ghost, status, errorMessage, acceptAll, acceptWord, dismiss } = useComposerComplete({
		enabled,
		minChars,
		autoContinue,
		connected,
		text,
		taRef,
		menuOpen,
		composing,
		messages,
		cwd,
		attachmentNames,
		fallbackModel,
	});

	const accept = useCallback(
		(next: string | null) => {
			if (next != null) applyText(next);
		},
		[applyText],
	);

	const handleKeyDown = useCallback<ComposerGhost["handleKeyDown"]>(
		(e) => {
			if (!ghost) return false;
			if (e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
				e.preventDefault();
				accept(acceptAll());
				return true;
			}
			if (e.key === "ArrowRight" && e.altKey && !e.ctrlKey && !e.metaKey) {
				e.preventDefault();
				accept(acceptWord());
				return true;
			}
			if (e.key === "Escape" && !e.ctrlKey && !e.metaKey && !e.altKey) {
				e.preventDefault();
				dismiss();
				return true;
			}
			return false;
		},
		[ghost, accept, acceptAll, acceptWord, dismiss],
	);

	const onScroll = useCallback((e: { currentTarget: HTMLTextAreaElement }) => {
		if (mirrorRef.current) mirrorRef.current.scrollTop = e.currentTarget.scrollTop;
	}, []);

	const overlay: ReactNode = (
		<>
			{ghost && (
				<div ref={mirrorRef} className="composer-ghost-mirror" aria-hidden="true">
					<span className="composer-ghost-prefix">{text}</span>
					<span className="composer-ghost-text">{ghost}</span>
				</div>
			)}
			{ghost ? (
				<button
					type="button"
					className="composer-ghost-accept"
					onMouseDown={(e) => e.preventDefault()}
					onClick={() => accept(acceptAll())}
				>
					{t("composerCompleteAccept")}
				</button>
			) : status === "loading" ? (
				<span className="composer-ghost-status" aria-live="polite">
					<span className="composer-ghost-spinner" aria-hidden="true" />
					{t("composerCompleteLoading")}
				</span>
			) : status === "error" ? (
				<span className="composer-ghost-status is-error" aria-live="polite" title={errorMessage || undefined}>
					{errorMessage ? `${t("composerCompleteFailed")}: ${errorMessage.slice(0, 120)}` : t("composerCompleteFailed")}
				</span>
			) : null}
		</>
	);

	return {
		mirrorRef,
		overlay,
		onScroll,
		onCompositionStart: () => setComposing(true),
		onCompositionEnd: () => setComposing(false),
		handleKeyDown,
	};
}
