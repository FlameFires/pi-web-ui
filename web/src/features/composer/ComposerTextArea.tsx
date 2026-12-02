import type { KeyboardEventHandler, ClipboardEventHandler, RefObject } from "react";
import { useT } from "../../i18n";
import { composerPlaceholder, type ComposerPlaceholderInput } from "./composer-placeholder";
import type { ComposerGhost } from "./use-composer-ghost";

/**
 * 输入框本体（`textarea` + 幽灵补全覆盖层 + 占位文案）。
 *
 * 它只是把「输入框那一坨 JSX」搬出 `ChatInput.tsx`：能力（补全请求、菜单、提交、草稿）
 * 仍在 ChatInput 与 `features/composer/*` 里，这里只负责渲染与事件转发。抽出来的理由
 * 与 `use-composer-ghost` 相同：行数棘轮只许降（`tests/unit/frontend-arch-guard.test.ts`）。
 */
export interface ComposerTextAreaProps {
	taRef: RefObject<HTMLTextAreaElement | null>;
	value: string;
	placeholder: Omit<ComposerPlaceholderInput, "t">;
	disabled: boolean;
	ghost: ComposerGhost;
	onChange: (value: string, caret: number) => void;
	/** 光标变化（at 菜单据此判断是否还在引用区间内）。 */
	onSelect?: (el: HTMLTextAreaElement) => void;
	onBlur?: () => void;
	onKeyDown: KeyboardEventHandler<HTMLTextAreaElement>;
	onPaste: ClipboardEventHandler<HTMLTextAreaElement>;
	/** 输入法结束时的额外收尾（`imeGuard`）。 */
	onCompositionEnd?: () => void;
}

export function ComposerTextArea({
	taRef,
	value,
	placeholder,
	disabled,
	ghost,
	onChange,
	onSelect,
	onBlur,
	onKeyDown,
	onPaste,
	onCompositionEnd,
}: ComposerTextAreaProps) {
	const t = useT();
	return (
		<div className="composer-ta-wrap">
			{ghost.overlay}
			<textarea
				ref={taRef}
				value={value}
				rows={1}
				placeholder={composerPlaceholder({ t, ...placeholder })}
				disabled={disabled}
				onChange={(e) => onChange(e.target.value, e.target.selectionStart ?? e.target.value.length)}
				onScroll={ghost.onScroll}
				onSelect={(e) => onSelect?.(e.target as HTMLTextAreaElement)}
				onCompositionStart={ghost.onCompositionStart}
				onCompositionEnd={() => {
					ghost.onCompositionEnd();
					onCompositionEnd?.();
				}}
				onBlur={onBlur}
				onKeyDown={onKeyDown}
				onPaste={onPaste}
			/>
		</div>
	);
}
