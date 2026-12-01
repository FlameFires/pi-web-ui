import type { PromptAttachment, AgentEngineCapabilities, SlashCommandInfo } from "../protocol.js";
import { DEFAULT_UNIVERSAL_CAPABILITIES } from "../engine-capabilities.js";
import { turnCostOf, type CostBasis, type TurnCostInput, type TurnCostResult } from "./turn-cost.js";

export interface AgentCapabilities {
	supportsTreeFork?: boolean;
	supportsHistoryEdit?: boolean;
	supportsToolPromptOverride?: boolean;
	supportsModelSwitch?: boolean;
	supportsThinkingLevels?: boolean;
	supportsAskUser?: boolean;
	nativeAskUser?: boolean;
	supportsSubagents?: boolean;
	mcpTransport?: "http" | "stdio" | "none";
	systemPromptChannel?: "append-flag" | "turn-prefix" | "none";
}

export interface InternalMcpEndpoint {
	url: string;
	token: string;
}

export interface AgentTurnUsage {
	inputTokens?: number;
	outputTokens?: number;
	cacheReadTokens?: number;
	cacheWriteTokens?: number;
	/** 成本读数（USD）；口径由 `costBasis` 决定，默认本回合值。 */
	costUSD?: number;
	/** `costUSD` 的口径：默认本回合值；`cumulative` = 会话累计读数（宿主取差分）。 */
	costBasis?: CostBasis;
	contextTokens?: number;
	contextWindow?: number;
}

export interface AgentTurnMeta {
	usage?: AgentTurnUsage;
	model?: string;
	/** 成本读数（USD）；不填时取 `usage.costUSD`。口径看 `usage.costBasis`。 */
	costUSD?: number;
	contextTokens?: number;
	contextWindow?: number;
}

export interface AgentEventSink {
	onSessionStarted?(sessionId: string): void;
	onTextDelta(delta: string): void;

	onThinkingDelta(delta: string): void;

	onToolStart(callId: string, toolName: string, args: Record<string, unknown>): void;

	onToolUpdate?(callId: string, outputDelta: string): void;

	onToolEnd(callId: string, result: { output?: string; error?: string }): void;

	onAskUserQuestions?(
		questions: import("../protocol.js").UiQuestion[],
		signal: AbortSignal,
	): Promise<import("../pending-question.js").QuestionResult>;

	onTurnComplete(meta?: AgentTurnMeta): void;

	onError(err: Error | string): void;

	/**
	 * Explicit opt-in for permission prompts. A `typeof onApprovalRequest === "function"`
	 * check is not reliable here: the session wraps the sink in a Proxy whose `get` trap
	 * returns a function for *every* key, so a sink without approval wiring would still
	 * look like it has one — the call is then silently dropped and the CLI waits forever.
	 */
	supportsApproval?: boolean;

	/**
	 * The engine asks a human to approve one tool call (Claude Code's `can_use_tool`).
	 * The host must eventually call the driver's `respondApproval`; otherwise the engine
	 * keeps waiting for the answer and the turn never finishes.
	 */
	onApprovalRequest?(
		requestId: string,
		toolName: string,
		params: Record<string, unknown>,
		options?: { suggestions?: unknown[] },
	): void;
}

export interface DriverModelInfo {
	id: string;
	name: string;
	provider?: string;
	reasoning?: boolean;
	vision?: boolean;
	input?: readonly string[];
	supportedThinkingLevels?: readonly string[];
	defaultThinkingLevel?: string;
	contextWindow?: number;
	contextWindowSource?: "discovered" | "override" | "unknown";
	discoverySource?: "discovered" | "override" | "cache" | "builtin";
}

export abstract class BaseAgentDriver {
	abstract readonly id: string;
	abstract readonly name: string;
	abstract readonly capabilities: AgentCapabilities;
	/** Inline images above this size are handed to the CLI as files instead (engine API limit). */
	readonly maxInlineImageBytes?: number;

	protected cwd: string;

	constructor(cwd: string) {
		this.cwd = cwd;
	}

	setCwd(cwd: string): void {
		this.cwd = cwd;
	}

	abstract sendPrompt(prompt: string, attachments: PromptAttachment[] | undefined, sink: AgentEventSink): Promise<void>;

	abstract abort(): Promise<void>;

	abstract createSession(): Promise<string>;

	abstract resumeSession(sessionId: string): Promise<void>;

	async forkSession?(_sessionId: string, _atEntryId?: number): Promise<string> {
		return "";
	}

	async listModels?(_forceRefresh?: boolean): Promise<DriverModelInfo[]> {
		return [];
	}

	async setModel?(_modelId: string): Promise<void> {}

	setThinkingLevel?(_level: string): void {}

	setSystemPromptAppendix?(_appendix: string): void {}

	setInternalMcp?(_endpoint: InternalMcpEndpoint | null): void {}

	getSupportedThinkingLevels?(_modelId?: string): string[] {
		return ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
	}

	getEngineCapabilities(): AgentEngineCapabilities {
		return {
			...DEFAULT_UNIVERSAL_CAPABILITIES,
			treeFork: this.capabilities.supportsTreeFork ?? false,
			messageEdit: this.capabilities.supportsHistoryEdit ?? false,
			toolPromptOverride: this.capabilities.supportsToolPromptOverride ?? false,
			subagents: this.capabilities.supportsSubagents ?? DEFAULT_UNIVERSAL_CAPABILITIES.subagents,
		};
	}

	/**
	 * 引擎自己的价格计算函数：本回合读数 → 本回合成本增量（USD）。
	 *
	 * 通用底座只在这里调一次，所有引擎走同一出口。默认实现就是「引擎报什么算什么」：
	 * `costBasis` 为 `cumulative` 的读数取差分（见 `turnCostOf`）。只报 token、不报成本的
	 * 引擎覆盖这个方法，用自家价目表算（`dsh` 的 `estimateCost` 就是这种形态）。
	 */
	computeTurnCost(input: TurnCostInput): TurnCostResult {
		return turnCostOf(input);
	}

	abstract dispose(): Promise<void> | void;

	async getSlashCommands?(): Promise<SlashCommandInfo[]> {
		return [];
	}

	async execSlashCommand?(
		_name: string,
		_args: string,
		_context?: {
			emitNotice?: (level: "info" | "warning" | "error", text: string, textEn?: string) => void;
			sink?: AgentEventSink;
		},
	): Promise<boolean> {
		return false;
	}

	async getSkills?(): Promise<Array<{ name: string; description: string; filePath?: string }>> {
		return [];
	}

	/** Permission mode surfaced in the UI (Claude Code only); undefined = driver has no such setting. */
	permissionModeOptions?(): string[];

	currentPermissionMode?(): string;

	setPermissionMode?(_mode: string): void;

	/** Answer an engine permission request. Drivers without permission plumbing return false. */
	async respondApproval(
		_requestId: string,
		_decision: "approve" | "edit" | "deny",
		_editedParams?: Record<string, unknown>,
		_reason?: string,
	): Promise<boolean> {
		return false;
	}

	/** True when `/name` must be sent to the native CLI verbatim instead of pi's slash handlers. */
	handlesNativeSlashCommand?(name: string): boolean;

	/** True once after the driver's native slash command list changed (e.g. learned from CLI init). */
	consumeSlashCommandsChanged?(): boolean;
}
