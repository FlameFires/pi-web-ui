import { useEffect } from "react";
import { subscribeInlineToolContinue } from "../../components/InlineToolCard";

/**
 * 行内工具卡的「继续」按钮 → 一条普通用户消息。
 *
 * 抽成 hook 是为了让 `App.tsx` 只留一行接线（行数棘轮只许降，
 * `tests/unit/frontend-arch-guard.test.ts`）；`send` 换身份时才重订阅，
 * 与组件生命周期一致。
 */
export function useInlineToolContinue(send: (msg: { type: "prompt"; text: string }) => void): void {
	useEffect(() => {
		return subscribeInlineToolContinue((text) => {
			send({ type: "prompt", text });
		});
	}, [send]);
}
