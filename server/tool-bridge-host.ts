import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { BackgroundPort } from "../packages/keel/src/contracts/background.js";
import type { ServerLang } from "./i18n.js";
import { createAskQuestionTool, type AskUserPort } from "../packages/keel/src/adapters/tools/ask-question.js";
import { makeAgentBotTool } from "./device-center/bot-creation-tool.js";
import { makeBgTaskTool } from "../packages/keel/src/adapters/tools/bg-task.js";
import { makeBrowserPageTool, type PageCallRequest, type PageCallResult } from "./browser-page-tool.js";
import { makeBrowserScriptTool } from "./browser-script-tool.js";
import { makeBrowserDesignTool } from "./browser-design-tool.js";
import { makeLspTool } from "./lsp-tool.js";
import { makePatchTool } from "./patch-tool.js";
import { makePresentFilesTool } from "./present-files-tool.js";
import { makePersistentTerminalTools, type PersistentTerminalToolsOptions, type TerminalManager } from "./terminals.js";

export interface KeelHostToolsOptions {
	cwd: string;
	ownerId: string;
	conversationId?: string;
	getLang: () => ServerLang;
	pageCall: (req: PageCallRequest, signal: { aborted?: boolean }, conversationId?: string) => Promise<PageCallResult>;
	background?: () => BackgroundPort | undefined;
	askUser?: AskUserPort;
	terminals?: TerminalManager;
	terminalOptions?: PersistentTerminalToolsOptions;
}

export function buildKeelHostTools(options: KeelHostToolsOptions): ToolDefinition[] {
	const pageClient = {
		pageCall: (req: PageCallRequest, signal: { aborted?: boolean }, convId?: string) =>
			options.pageCall(req, signal, convId ?? options.conversationId),
	};
	return [
		...(options.askUser
			? [createAskQuestionTool({ waiter: options.askUser, conversationId: options.conversationId })]
			: []),
		...(options.terminals
			? makePersistentTerminalTools(options.terminals, options.cwd, options.getLang, options.terminalOptions)
			: []),
		makeBrowserPageTool(pageClient, options.conversationId),
		makeBrowserScriptTool(pageClient, options.conversationId),
		makeBrowserDesignTool(pageClient, options.conversationId),
		makePresentFilesTool(options.cwd, { getLang: options.getLang }),
		makeLspTool({ cwd: options.cwd, ownerId: options.ownerId, lang: options.getLang }),
		makePatchTool({ cwd: options.cwd, ownerId: options.ownerId, lang: options.getLang }),
		makeAgentBotTool(),
		makeBgTaskTool({ background: options.background ?? (() => undefined) }),
	];
}
