import type { PromptAttachment, SlashCommandInfo, UiQuestion } from "../../protocol.js";
import type { QuestionResult } from "../../pending-question.js";
import {
	BaseAgentDriver,
	type AgentCapabilities,
	type AgentEventSink,
	type AgentTurnUsage,
	type DriverModelInfo,
	type InternalMcpEndpoint,
} from "../driver-base.js";
import { AgyDriver, type AgyDriverOptions } from "./agy.js";
import { AgyAcpServer, type AgyServerRequest } from "./agy-acp.js";
import { resolveEngineCliLaunch } from "../../engine-cli.js";
import { spawnChildPiped } from "../../spawn-child.js";
import { decodeInlineImage, describeCliAttachment } from "../universal-attachments.js";
import { collectEnabledMcpServers, withInternalMcpServer } from "../engine-mcp.js";

interface ActiveRun {
	server: AgyAcpServer;
	sessionId: string;
	done: Promise<void>;
	cancelled: boolean;
	stopped?: Promise<void>;
}

function acpMcpServers(endpoint: InternalMcpEndpoint | null, cwd: string, options: AgyDriverOptions) {
	const servers = withInternalMcpServer(
		collectEnabledMcpServers({ cwd, agentDir: options.agentDir, dataDir: options.dataDir }),
		endpoint,
	);
	return Object.entries(servers).map(([name, spec]) =>
		spec.url
			? {
					name,
					type: "http",
					url: spec.url,
					...(spec.headers ? { headers: spec.headers } : {}),
				}
			: { name, command: spec.command, args: spec.args ?? [], ...(spec.env ? { env: spec.env } : {}) },
	);
}

function questionsFromElicitation(schema: Record<string, any>): UiQuestion[] {
	const properties = schema?.properties;
	if (!properties || typeof properties !== "object") return [];
	const questions: UiQuestion[] = [];
	for (const [id, value] of Object.entries(properties as Record<string, any>)) {
		if (id.endsWith("_other") || !value || typeof value !== "object") continue;
		const optionSchema = Array.isArray(value.oneOf) ? value.oneOf : value.items?.oneOf;
		const options = Array.isArray(optionSchema)
			? optionSchema
					.filter((option: any) => typeof option?.title === "string")
					.map((option: any) => ({ label: option.title as string, const: option.const }))
			: [];
		questions.push({
			id,
			question: typeof value.title === "string" ? value.title : id,
			options: options.map(({ label }) => ({ label })),
			...(value.type === "array" || Array.isArray(value.items?.oneOf) ? { multiSelect: true } : {}),
		});
	}
	return questions;
}

function elicitationContent(
	questions: UiQuestion[],
	schema: Record<string, any>,
	result: QuestionResult,
): Record<string, unknown> {
	if (result === null || (typeof result === "object" && !Array.isArray(result))) return {};
	const content: Record<string, unknown> = {};
	const properties = (schema?.properties ?? {}) as Record<string, any>;
	for (const question of questions) {
		const answer = result.find((item) => item.id === question.id);
		if (!answer) continue;
		const property = properties[question.id];
		const optionSchema = Array.isArray(property?.oneOf) ? property.oneOf : property?.items?.oneOf;
		const selected = answer.selected
			.map((label) => optionSchema?.find((option: any) => option?.title === label)?.const)
			.filter((value: unknown) => value !== undefined);
		if (selected.length > 0) content[question.id] = question.multiSelect ? selected : selected[0];
		if (answer.custom?.trim()) content[`${question.id}_other`] = answer.custom.trim();
	}
	return content;
}

function toolOutput(update: Record<string, any>): { output?: string; error?: string } {
	const content = Array.isArray(update.content)
		? update.content
				.map((item: any) => {
					if (typeof item?.content?.text === "string") return item.content.text;
					if (typeof item?.text === "string") return item.text;
					return "";
				})
				.filter(Boolean)
				.join("\n")
		: "";
	const output = content || (update.rawOutput !== undefined ? JSON.stringify(update.rawOutput) : update.output);
	return {
		...(output !== undefined ? { output: typeof output === "string" ? output : JSON.stringify(output) } : {}),
		...(update.status === "failed" || update.error
			? { error: String(update.error?.message ?? update.error ?? `Agy ${update.name ?? "tool"} failed`) }
			: {}),
	};
}

export class AgyAcpDriver extends BaseAgentDriver {
	readonly id = "agy";
	readonly name = "Antigravity";
	readonly capabilities: AgentCapabilities = {
		supportsTreeFork: false,
		supportsHistoryEdit: false,
		supportsToolPromptOverride: false,
		supportsModelSwitch: true,
		supportsThinkingLevels: true,
		supportsAskUser: true,
		nativeAskUser: true,
		supportsSubagents: true,
		mcpTransport: "http",
		systemPromptChannel: "turn-prefix",
	};
	private readonly catalog: AgyDriver;
	private sessionId = "";
	private model = "default";
	private thinkingLevel = "medium";
	private systemPromptAppendix = "";
	private internalMcp: InternalMcpEndpoint | null = null;
	private active?: ActiveRun;
	private disposed = false;
	private nativeSlashCommands: string[] = [];
	private slashCommandsChanged = false;

	constructor(
		cwd: string,
		private readonly options: AgyDriverOptions = {},
	) {
		super(cwd);
		this.catalog = new AgyDriver(cwd, options);
	}

	async createSession(): Promise<string> {
		this.sessionId = "";
		return "";
	}
	async resumeSession(sessionId: string): Promise<void> {
		this.sessionId = sessionId;
	}
	getActiveSessionId(): string {
		return this.sessionId;
	}
	async setModel(modelId: string): Promise<void> {
		this.model = modelId.replace(/^agy\//, "");
		await this.catalog.setModel(modelId);
		const supported = this.catalog.getSupportedThinkingLevels(modelId);
		if (supported.length > 0 && !supported.includes(this.thinkingLevel)) {
			this.thinkingLevel = this.catalog.getDefaultThinkingLevel(modelId);
		}
	}
	setThinkingLevel(level: string): void {
		const supported = this.catalog.getSupportedThinkingLevels(this.model);
		this.thinkingLevel = supported.includes(level) ? level : this.catalog.getDefaultThinkingLevel(this.model);
		this.catalog.setThinkingLevel(this.thinkingLevel);
	}
	getDefaultThinkingLevel(modelId?: string): string {
		return this.catalog.getDefaultThinkingLevel(modelId);
	}
	getSupportedThinkingLevels(modelId?: string): string[] {
		return this.catalog.getSupportedThinkingLevels(modelId);
	}
	getDiscoveryState() {
		return this.catalog.getDiscoveryState();
	}
	async listModels(forceRefresh = false): Promise<DriverModelInfo[]> {
		return this.catalog.listModels(forceRefresh);
	}
	override setSystemPromptAppendix(appendix: string): void {
		this.systemPromptAppendix = appendix.trim();
	}
	override setInternalMcp(endpoint: InternalMcpEndpoint | null): void {
		this.internalMcp = endpoint;
	}
	async getSlashCommands(): Promise<SlashCommandInfo[]> {
		return this.nativeSlashCommands.map((name) => ({ name, description: name, source: "builtin" }));
	}
	consumeSlashCommandsChanged(): boolean {
		const changed = this.slashCommandsChanged;
		this.slashCommandsChanged = false;
		return changed;
	}

	async sendPrompt(prompt: string, attachments: PromptAttachment[] | undefined, sink: AgentEventSink): Promise<void> {
		if (this.disposed) throw new Error("Antigravity driver disposed");
		if (this.active) throw new Error("Antigravity is already running");
		const cwd = this.cwd;
		const input = !this.sessionId && this.systemPromptAppendix ? `${this.systemPromptAppendix}\n\n${prompt}` : prompt;
		const content: Array<Record<string, unknown>> = [{ type: "text", text: input }];
		for (const attachment of attachments ?? []) {
			if (attachment.imageData && !attachment.fileData && !attachment.uploadPath) {
				const image = decodeInlineImage(attachment);
				if (!image) throw new Error("Unsupported Antigravity image format");
				content.push({ type: "image", data: image.data, mimeType: image.mimeType });
				continue;
			}
			const note = describeCliAttachment(attachment);
			if (note) content[0]!.text += `\n${note}`;
		}
		const launch = resolveEngineCliLaunch("agy", { executablePath: this.options.executablePath, cwd });
		const args = [...launch.args, "acp", "--stdio", "--disable-telemetry", "--dangerously-skip-permissions"];
		const meta = this.catalog.getSupportedThinkingLevels(this.model);
		if (this.model !== "default") args.push("--model", this.model);
		if (meta.length > 0 && ["low", "medium", "high", "xhigh", "max"].includes(this.thinkingLevel)) {
			args.push("--effort", this.thinkingLevel);
		}
		const spawned = spawnChildPiped({ cmd: launch.file, args, cwd });
		let finish!: () => void;
		const run: ActiveRun = {
			server: undefined as unknown as AgyAcpServer,
			sessionId: this.sessionId,
			cancelled: false,
			done: new Promise<void>((resolve) => {
				finish = resolve;
			}),
		};
		this.active = run;
		let settled = false;
		let replaying = false;
		let usage: AgentTurnUsage | undefined;
		let contextWindow: number | undefined;
		const startedTools = new Set<string>();
		const endedTools = new Set<string>();
		const noteSession = (sessionId: unknown) => {
			if (typeof sessionId !== "string" || !sessionId || this.sessionId === sessionId) return;
			this.sessionId = sessionId;
			run.sessionId = sessionId;
			sink.onSessionStarted?.(sessionId);
		};
		const finishTurn = (error?: Error) => {
			if (settled) return;
			settled = true;
			if (this.active === run) this.active = undefined;
			if (run.cancelled) finish();
			else if (error) sink.onError(error);
			else sink.onTurnComplete({ ...(usage ? { usage } : {}), model: this.model });
			finish();
		};
		const handleRequest = async (request: AgyServerRequest): Promise<unknown> => {
			if (request.method === "elicitation/create") {
				const schema = request.params.requestedSchema ?? {};
				const questions = questionsFromElicitation(schema);
				const controller = run.server.createQuestionController();
				let result: QuestionResult = null;
				if (typeof sink.onAskUserQuestions === "function" && questions.length > 0 && !controller.signal.aborted) {
					result = await new Promise<QuestionResult>((resolve) => {
						const done = (value: QuestionResult) => {
							controller.signal.removeEventListener("abort", abort);
							resolve(value);
						};
						const abort = () => done(null);
						controller.signal.addEventListener("abort", abort, { once: true });
						void sink.onAskUserQuestions!(questions, controller.signal).then(done, () => done(null));
					});
				}
				run.server.finishQuestionController(controller);
				if (result === null || (typeof result === "object" && !Array.isArray(result))) return { action: "cancel" };
				return { action: "accept", content: elicitationContent(questions, schema, result) };
			}
			if (request.method === "session/request_permission") return { outcome: { outcome: "cancelled" } };
			throw new Error(`Unsupported Agy ACP request: ${request.method}`);
		};
		const server = new AgyAcpServer(
			spawned.child,
			spawned,
			({ method, params }) => {
				if (run.cancelled || settled || method !== "session/update") return;
				const update = params.update ?? {};
				if (replaying && update.sessionUpdate !== "available_commands_update") return;
				if (update.sessionUpdate === "agent_message_chunk" && typeof update.content?.text === "string") {
					sink.onTextDelta(update.content.text);
				} else if (update.sessionUpdate === "agent_thought_chunk" && typeof update.content?.text === "string") {
					sink.onThinkingDelta(update.content.text);
				} else if (update.sessionUpdate === "tool_call") {
					const id = String(update.toolCallId ?? "");
					if (id && !startedTools.has(id)) {
						startedTools.add(id);
						sink.onToolStart(id, String(update.name ?? "tool"), update.args ?? {});
					}
				} else if (update.sessionUpdate === "tool_call_update") {
					const id = String(update.toolCallId ?? "");
					if (id && !startedTools.has(id)) {
						startedTools.add(id);
						sink.onToolStart(id, String(update.name ?? "tool"), update.args ?? {});
					}
					if (id && (update.status === "completed" || update.status === "failed") && !endedTools.has(id)) {
						endedTools.add(id);
						sink.onToolEnd(id, toolOutput(update));
					}
				} else if (update.sessionUpdate === "usage_update" && typeof update.size === "number") {
					contextWindow = update.size;
				} else if (update.sessionUpdate === "available_commands_update" && Array.isArray(update.availableCommands)) {
					this.nativeSlashCommands = update.availableCommands
						.map((command: any) => String(command.name))
						.filter(Boolean);
					this.slashCommandsChanged = true;
				}
			},
			handleRequest,
		);
		run.server = server;
		try {
			await server.initialize();
			const mcpServers = acpMcpServers(this.internalMcp, cwd, this.options);
			const sessionParams = { cwd, mcpServers };
			let sessionResult: any;
			if (this.sessionId) {
				replaying = true;
				try {
					sessionResult = await server.request("session/load", { ...sessionParams, sessionId: this.sessionId });
				} finally {
					replaying = false;
				}
			} else {
				sessionResult = await server.request("session/new", sessionParams);
			}
			run.sessionId = String(sessionResult.sessionId ?? run.sessionId);
			noteSession(run.sessionId);
			const promptResult = await server.request("session/prompt", { sessionId: run.sessionId, prompt: content }, 0);
			const resultUsage = promptResult.usage ?? {};
			const cached = Number(resultUsage.cachedReadTokens ?? 0);
			usage = {
				inputTokens: Math.max(0, Number(resultUsage.inputTokens ?? 0) - cached),
				cacheReadTokens: cached,
				...(resultUsage.cachedWriteTokens ? { cacheWriteTokens: Number(resultUsage.cachedWriteTokens) } : {}),
				outputTokens: Number(resultUsage.outputTokens ?? 0),
				...(typeof resultUsage.totalTokens === "number" ? { contextTokens: resultUsage.totalTokens } : {}),
				...(contextWindow ? { contextWindow } : {}),
			};
			if (promptResult.stopReason === "cancelled" && !run.cancelled) finishTurn(new Error("Agy turn cancelled"));
			else finishTurn();
		} catch (error) {
			finishTurn(error instanceof Error ? error : new Error(String(error)));
		} finally {
			await this.stopRun(run);
		}
	}

	private stopRun(run: ActiveRun): Promise<void> {
		if (run.stopped) return run.stopped;
		run.stopped = (async () => {
			if (run.cancelled) {
				await run.server.settleQuestions();
				if (run.sessionId) await run.server.cancel(run.sessionId);
			}
			await run.server.stop();
			await run.done;
		})();
		return run.stopped;
	}
	async abort(): Promise<void> {
		if (!this.active) return;
		this.active.cancelled = true;
		await this.stopRun(this.active);
	}
	async dispose(): Promise<void> {
		this.disposed = true;
		await this.abort();
		this.catalog.dispose();
	}
}
