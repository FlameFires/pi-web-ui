/**
 * 输入框占位文案的唯一判定（会话状态 → 该说哪句话）。
 *
 * 原来它是 `ChatInput.tsx` 里一段 20 行的嵌套三元，跟着输入框一起越长越长
 * （`tests/unit/frontend-arch-guard.test.ts` 的行数棘轮只许降）。判定本身是纯函数，
 * 抽出来才能单独说清「哪种状态优先」。
 */
import type { Translate } from "../../i18n";

export interface ComposerPlaceholderInput {
	t: Translate;
	/** 群组设备列表：非空（即可见）就是群组输入模式。 */
	groupDevices?: readonly unknown[];
	groupPrimaryBotName?: string;
	connected: boolean;
	/** 当前有待答问题，输入框是补充答案的入口。 */
	questionTakesComposer: boolean;
	goalMode: boolean;
	streaming: boolean;
	botDraftMode: boolean;
	effectivePlanMode: boolean;
	isModEnter: boolean;
	idleProjectName: string;
}

export function composerPlaceholder(input: ComposerPlaceholderInput): string {
	const { t } = input;
	if (input.groupDevices) {
		return input.groupPrimaryBotName
			? t("chatInputGroupPlaceholderWithBot", { name: input.groupPrimaryBotName })
			: t("chatInputGroupPlaceholder");
	}
	if (!input.connected) return t("placeholderConnecting");
	if (input.questionTakesComposer && !input.goalMode) return t("placeholderQuestionSupplement");
	if (input.streaming) return t("placeholderStreaming");
	if (input.botDraftMode) return t("agentBotsCreatePlaceholder");
	if (input.goalMode) return t("goalBarPlaceholder");
	if (input.effectivePlanMode) return t("placeholderPlanMode");
	return input.isModEnter
		? t("placeholderIdleMod", { name: input.idleProjectName })
		: t("placeholderIdle", { name: input.idleProjectName });
}
