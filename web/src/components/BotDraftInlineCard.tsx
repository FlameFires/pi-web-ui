import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FiCpu, FiCheck } from "react-icons/fi";
import { openBotChat } from "../bot-chat";
import { botDraftActionErrorText } from "../bot-draft-action";
import { useT } from "../i18n";
import { BotEditorForm, useBotOptions, type BotFormData } from "./BotEditorForm";
import { deviceGroupRequest } from "./DeviceGroupSection";
import {
	InlineToolCard,
	requestInlineToolContinue,
	resolveInlineToolResult,
	type InlineToolResultLike,
} from "./InlineToolCard";
import "./agent-bots.css";

export interface AgentBotDraftDetail {
	id: string;
	name: string;
	description: string;
	systemPrompt?: string;
	useGlobalPrompt?: boolean;
	promptSections?: string[];
	trigger?: string;
	cwd: string;
	model?: { provider: string; modelId: string };
	tools: string[];
	skills?: string[];
	mcpServers?: string[];
	needsApproval?: string[];
	rationale?: string;
	blocking?: boolean;
	settledStatus?: "created" | "revised" | "discarded";
	settledBotId?: string;
	settledFeedback?: string;
}

export function parseAgentBotDraftDetail(details: unknown): AgentBotDraftDetail | null {
	if (!details || typeof details !== "object" || Array.isArray(details)) return null;
	const raw = details as {
		op?: unknown;
		blocking?: unknown;
		draft?: unknown;
		status?: unknown;
		botId?: unknown;
		feedback?: unknown;
	};
	if (raw.op !== "draft" || !raw.draft || typeof raw.draft !== "object" || Array.isArray(raw.draft)) return null;
	const d = raw.draft as Record<string, unknown>;
	if (typeof d.id !== "string" || !d.id || typeof d.name !== "string") return null;
	const rawModel = d.model as { provider?: unknown; modelId?: unknown } | undefined;
	const model =
		rawModel && typeof rawModel.provider === "string" && typeof rawModel.modelId === "string"
			? { provider: rawModel.provider, modelId: rawModel.modelId }
			: undefined;
	const settledStatus =
		raw.status === "created" || raw.status === "revised" || raw.status === "discarded" ? raw.status : undefined;
	return {
		id: d.id,
		name: d.name,
		description: typeof d.description === "string" ? d.description : "",
		systemPrompt: typeof d.systemPrompt === "string" ? d.systemPrompt : "",
		useGlobalPrompt: typeof d.useGlobalPrompt === "boolean" ? d.useGlobalPrompt : undefined,
		promptSections: Array.isArray(d.promptSections)
			? d.promptSections.filter((x): x is string => typeof x === "string")
			: undefined,
		trigger: typeof d.trigger === "string" ? d.trigger : "on_demand",
		cwd: typeof d.cwd === "string" ? d.cwd : "",
		model,
		tools: Array.isArray(d.tools) ? d.tools.filter((x): x is string => typeof x === "string") : [],
		skills: Array.isArray(d.skills) ? d.skills.filter((x): x is string => typeof x === "string") : [],
		mcpServers: Array.isArray(d.mcpServers) ? d.mcpServers.filter((x): x is string => typeof x === "string") : [],
		needsApproval: Array.isArray(d.needsApproval)
			? d.needsApproval.filter((x): x is string => typeof x === "string")
			: [],
		rationale: typeof d.rationale === "string" ? d.rationale : undefined,
		blocking: typeof raw.blocking === "boolean" ? raw.blocking : true,
		settledStatus,
		settledBotId: typeof raw.botId === "string" ? raw.botId : undefined,
		settledFeedback: typeof raw.feedback === "string" ? raw.feedback : undefined,
	};
}

export function parseAgentBotDraftDetailText(text: string | undefined): AgentBotDraftDetail | null {
	if (!text) return null;
	try {
		return parseAgentBotDraftDetail(JSON.parse(text));
	} catch {
		return null;
	}
}

export function parseAgentBotDraftArgs(argumentsText: string | undefined): AgentBotDraftDetail | null {
	if (!argumentsText) return null;
	let raw: unknown;
	try {
		raw = JSON.parse(argumentsText);
	} catch {
		return null;
	}
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const d = raw as Record<string, unknown>;
	if (d.op !== "draft" || typeof d.name !== "string" || !d.name.trim()) return null;
	const rawModel = d.model as { provider?: unknown; modelId?: unknown } | undefined;
	const model =
		rawModel && typeof rawModel.provider === "string" && typeof rawModel.modelId === "string"
			? { provider: rawModel.provider, modelId: rawModel.modelId }
			: undefined;
	return {
		id: "",
		name: d.name,
		description: typeof d.description === "string" ? d.description : "",
		systemPrompt: typeof d.systemPrompt === "string" ? d.systemPrompt : "",
		trigger: "on_demand",
		cwd: typeof d.cwd === "string" ? d.cwd : "",
		model,
		tools: Array.isArray(d.tools) ? d.tools.filter((x): x is string => typeof x === "string") : [],
		skills: Array.isArray(d.skills) ? d.skills.filter((x): x is string => typeof x === "string") : [],
		mcpServers: Array.isArray(d.mcpServers) ? d.mcpServers.filter((x): x is string => typeof x === "string") : [],
		rationale: typeof d.rationale === "string" ? d.rationale : undefined,
	};
}

/**
 * 解析 agent_bot 工具调用对应的草案卡片数据。
 * 工具失败或已结束但无草案详情时返回 null，避免回落参数渲染无效表单。
 */
export function resolveAgentBotDraftDetail({
	result,
	liveText,
	statusIsError,
}: {
	argumentsText?: string;
	result?: InlineToolResultLike;
	liveText?: string;
	statusIsError?: boolean;
}): AgentBotDraftDetail | null {
	return resolveInlineToolResult({
		result,
		liveText,
		statusIsError,
		parseDetail: parseAgentBotDraftDetail,
		parseDetailText: parseAgentBotDraftDetailText,
		// 不再从流式 argumentsText 提前渲染半成品表单，等工具完整生成落库后再展示卡片。
		parseArgs: () => null,
	});
}

function draftActionWords(t: ReturnType<typeof useT>) {
	return {
		"needs-approval": t("agentBotsDraftNeedsApproval"),
		"cwd-invalid": t("agentBotsDraftCwdInvalid"),
		busy: t("agentBotsDraftBusy"),
		missing: t("agentBotsDraftMissing"),
		failed: t("agentBotsDraftActionFailed"),
	};
}

export function BotDraftInlineCard({ draft }: { draft: AgentBotDraftDetail }) {
	const t = useT();
	const [form, setForm] = useState<BotFormData>({
		name: draft.name,
		description: draft.description,
		systemPrompt: draft.systemPrompt ?? "",
		useGlobalPrompt: draft.useGlobalPrompt,
		promptSections: draft.promptSections,
		cwd: draft.cwd,
		model: draft.model,
		tools: draft.tools,
		skills: draft.skills ?? [],
		mcpServers: draft.mcpServers ?? [],
	});
	const [resolvedId, setResolvedId] = useState(draft.id);
	const effectiveId = draft.id || resolvedId;
	const [granted, setGranted] = useState<string[]>([]);
	const [feedback, setFeedback] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [status, setStatus] = useState<"pending" | "created" | "revised" | "discarded" | "missing">(
		draft.settledStatus ?? "pending",
	);
	const [createdBotId, setCreatedBotId] = useState<string | null>(draft.settledBotId ?? null);
	const [drawerOpen, setDrawerOpen] = useState(false);
	const [modelOpen, setModelOpen] = useState(false);
	const drawerRef = useRef<HTMLDialogElement | null>(null);
	const dirtyRef = useRef(false);

	useEffect(() => {
		if (!drawerOpen) return;
		const panel = drawerRef.current;
		const previousFocus = document.activeElement as HTMLElement | null;
		const previousOverflow = document.body.style.overflow;
		document.body.style.overflow = "hidden";
		panel?.showModal?.();
		return () => {
			panel?.close?.();
			document.body.style.overflow = previousOverflow;
			previousFocus?.focus();
		};
	}, [drawerOpen]);

	useEffect(() => {
		if (!dirtyRef.current && status === "pending") {
			setForm({
				name: draft.name,
				description: draft.description,
				systemPrompt: draft.systemPrompt ?? "",
				useGlobalPrompt: draft.useGlobalPrompt,
				promptSections: draft.promptSections,
				cwd: draft.cwd,
				model: draft.model,
				tools: draft.tools,
				skills: draft.skills ?? [],
				mcpServers: draft.mcpServers ?? [],
			});
		}
	}, [
		draft.id,
		draft.name,
		draft.description,
		draft.systemPrompt,
		draft.useGlobalPrompt,
		draft.promptSections,
		draft.cwd,
		draft.model,
		draft.tools,
		draft.skills,
		draft.mcpServers,
		status,
	]);

	useEffect(() => {
		if (draft.settledStatus && status === "pending") {
			setStatus(draft.settledStatus);
		}
		if (draft.settledBotId && !createdBotId) {
			setCreatedBotId(draft.settledBotId);
		}
	}, [draft.settledStatus, draft.settledBotId, status, createdBotId]);
	const {
		options,
		loading: optionsLoading,
		error: optionsError,
		reload: reloadOptions,
	} = useBotOptions(status === "pending");

	// 同步服务端最新草案（补齐完整字段、解析运行中的草案 ID，或更新已处理状态）。
	useEffect(() => {
		if (draft.settledStatus) return;
		let stopped = false;
		const controller = new AbortController();
		const sync = async () => {
			try {
				const panel = await deviceGroupRequest<{
					drafts?: Array<{
						id: string;
						name: string;
						description: string;
						systemPrompt?: string;
						cwd: string;
						model?: { provider: string; modelId: string };
						tools: string[];
						skills?: string[];
						mcpServers?: string[];
					}>;
				}>("bot-panel", controller.signal);
				if (controller.signal.aborted || stopped) return false;
				const list = panel.drafts ?? [];
				const live = draft.id
					? list.find((item) => item.id === draft.id)
					: list.find((item) => item.name === draft.name);
				if (!live) {
					if (draft.id) setStatus((cur) => (cur === "pending" ? "missing" : cur));
					return false;
				}
				if (!draft.id) setResolvedId(live.id);
				setForm((cur) => ({
					// 面板只是「补齐/校订」草案：先留住本地表单里的字段（`useGlobalPrompt` /
					// `promptSections` 等面板投影里没有的），否则同步一次就把它们抹掉，
					// 确认时静默丢成默认段。
					...cur,
					name: cur.name === draft.name ? live.name : cur.name,
					description: cur.description === draft.description ? live.description : cur.description,
					cwd: cur.cwd === draft.cwd ? live.cwd : cur.cwd,
					systemPrompt:
						cur.systemPrompt === (draft.systemPrompt ?? "") && typeof live.systemPrompt === "string"
							? live.systemPrompt
							: cur.systemPrompt,
					model: cur.model ?? live.model,
					tools: cur.tools.length === draft.tools.length ? live.tools : cur.tools,
					skills: cur.skills.length === (draft.skills?.length ?? 0) && live.skills ? live.skills : cur.skills,
					mcpServers:
						cur.mcpServers.length === (draft.mcpServers?.length ?? 0) && live.mcpServers
							? live.mcpServers
							: cur.mcpServers,
				}));
				return true;
			} catch {
				return false;
			}
		};
		let timer: number | undefined;
		void sync().then((ok) => {
			if (!ok && !draft.id && !stopped) {
				timer = window.setInterval(() => {
					void sync().then((found) => {
						if (found && timer !== undefined) {
							window.clearInterval(timer);
							timer = undefined;
						}
					});
				}, 600);
			}
		});
		return () => {
			stopped = true;
			if (timer !== undefined) window.clearInterval(timer);
			controller.abort();
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [draft.id, draft.name, draft.settledStatus]);

	const highPrivSet = useMemo(() => {
		const set = new Set(draft.needsApproval ?? []);
		for (const entry of options?.tools ?? []) {
			if (entry.warning === "high_privilege") set.add(entry.id);
		}
		return set;
	}, [draft.needsApproval, options?.tools]);

	const activeHighPriv = useMemo(() => form.tools.filter((tool) => highPrivSet.has(tool)), [form.tools, highPrivSet]);
	const ready =
		status === "pending" &&
		Boolean(effectiveId) &&
		form.name.trim().length > 0 &&
		form.cwd.trim().length > 0 &&
		form.systemPrompt.trim().length > 0 &&
		activeHighPriv.every((tool) => granted.includes(tool));

	const toggleGrant = useCallback((tool: string, checked: boolean) => {
		setGranted((cur) => (checked ? [...new Set([...cur, tool])] : cur.filter((x) => x !== tool)));
	}, []);

	const isBlocking = draft.blocking !== false;

	const handleApprove = useCallback(async () => {
		if (!ready || busy || !effectiveId) return;
		setBusy(true);
		setError("");
		const controller = new AbortController();
		try {
			const approvedTools = [...new Set([...form.tools.filter((tool) => !highPrivSet.has(tool)), ...granted])];
			const result = await deviceGroupRequest<{ bot?: { id: string } }>(
				`bot-drafts/${encodeURIComponent(effectiveId)}/approve`,
				controller.signal,
				{
					name: form.name.trim(),
					description: form.description.trim(),
					systemPrompt: form.systemPrompt.trim(),
					...(form.useGlobalPrompt !== undefined ? { useGlobalPrompt: form.useGlobalPrompt } : {}),
					...(form.promptSections !== undefined ? { promptSections: form.promptSections } : {}),
					cwd: form.cwd.trim(),
					model: form.model ?? null,
					tools: form.tools,
					skills: form.skills,
					mcpServers: form.mcpServers,
					approvedTools,
				},
			);
			window.dispatchEvent(new CustomEvent("pi-web-ui:device-bots-changed"));
			const botId = result.bot?.id ?? null;
			setCreatedBotId(botId);
			setDrawerOpen(false);
			setModelOpen(false);
			setStatus("created");
			if (isBlocking) {
				requestInlineToolContinue(`我已确认并创建智能体「${form.name.trim()}」${botId ? `（id: ${botId}）` : ""}。`);
			}
		} catch (cause) {
			setError(botDraftActionErrorText(cause, draftActionWords(t)));
		} finally {
			setBusy(false);
		}
	}, [busy, effectiveId, form, granted, highPrivSet, isBlocking, ready, t]);

	const handleDiscard = useCallback(async () => {
		if (busy || status !== "pending" || !effectiveId) return;
		setBusy(true);
		setError("");
		const controller = new AbortController();
		try {
			await deviceGroupRequest(`bot-drafts/${encodeURIComponent(effectiveId)}/discard`, controller.signal, {});
			window.dispatchEvent(new CustomEvent("pi-web-ui:device-bots-changed"));
			setStatus("discarded");
			if (isBlocking) {
				requestInlineToolContinue(`我已取消智能体「${form.name.trim()}」的草案。`);
			}
		} catch (cause) {
			setError(botDraftActionErrorText(cause, draftActionWords(t)));
		} finally {
			setBusy(false);
		}
	}, [busy, effectiveId, form.name, isBlocking, status, t]);

	const handleRevise = useCallback(async () => {
		const clean = feedback.trim();
		if (busy || status !== "pending" || !clean || !effectiveId) return;
		setBusy(true);
		setError("");
		const controller = new AbortController();
		try {
			await deviceGroupRequest(`bot-drafts/${encodeURIComponent(effectiveId)}/revise`, controller.signal, {
				feedback: clean,
			});
			setStatus("revised");
			if (isBlocking) {
				requestInlineToolContinue(
					`请根据以下修改意见重新调用 agent_bot(op="draft") 生成「${form.name.trim()}」的草案：${clean}`,
				);
			}
		} catch (cause) {
			setError(botDraftActionErrorText(cause, draftActionWords(t)));
		} finally {
			setBusy(false);
		}
	}, [busy, effectiveId, feedback, form.name, isBlocking, status, t]);

	if (status === "created") {
		return (
			<InlineToolCard
				settled
				icon={<FiCheck size={13} />}
				iconClassName="is-ok"
				title={form.name}
				badge={t("agentBotsInlineCreated")}
				badgeClassName="bot-draft-inline-status is-ok"
				subtitle={form.description || undefined}
				actions={
					createdBotId ? (
						<button type="button" className="lp-bot-draft-primary" onClick={() => openBotChat(createdBotId)}>
							{t("agentBotsMenuChat")}
						</button>
					) : undefined
				}
			/>
		);
	}

	if (status === "revised" || status === "discarded" || status === "missing") {
		const revisedText = feedback.trim() || draft.settledFeedback;
		return (
			<InlineToolCard
				settled
				icon={<FiCpu size={13} />}
				title={form.name}
				badge={
					status === "revised"
						? t("agentBotsInlineRevised")
						: status === "discarded"
							? t("agentBotsInlineDiscarded")
							: t("agentBotsInlineHandled")
				}
				badgeClassName="bot-draft-inline-status"
				subtitle={status === "revised" && revisedText ? revisedText : undefined}
			/>
		);
	}

	return (
		<>
			<InlineToolCard
				blocking={isBlocking}
				icon={<FiCpu size={13} />}
				title={form.name || t("agentBotsInlineTitle")}
				badge={t("agentBotsTriggerOnDemand")}
				subtitle={form.description || draft.rationale || undefined}
				error={error || undefined}
				actions={
					<>
						<button type="button" disabled={busy} onClick={() => setDrawerOpen(true)}>
							{t("agentBotsMenuEdit")}
						</button>
						<button
							type="button"
							className="lp-bot-draft-primary"
							disabled={!ready || busy}
							onClick={() => void handleApprove()}
						>
							{busy ? t("agentBotsApproving") : t("agentBotsApprove")}
						</button>
						<button type="button" disabled={busy} onClick={() => void handleDiscard()}>
							{t("agentBotsDiscard")}
						</button>
					</>
				}
			>
				<div className="bot-draft-inline-summary">
					{form.cwd && <span className="lp-memory-meta">{form.cwd}</span>}
					{form.model && (
						<span className="lp-memory-meta">
							{form.model.provider}/{form.model.modelId}
						</span>
					)}
					<span className="lp-memory-meta">
						{form.tools.length} tools · {form.skills.length} skills · {form.mcpServers.length} MCP
					</span>
				</div>

				{activeHighPriv.length > 0 && (
					<div className="bot-draft-inline-grants">
						<span className="bot-draft-inline-hint">{t("agentBotsDraftHint")}</span>
						<div className="bot-draft-inline-grant-list">
							{activeHighPriv.map((tool) => (
								<label key={tool} className="bot-draft-inline-chip is-high">
									<input
										type="checkbox"
										checked={granted.includes(tool)}
										disabled={busy}
										onChange={(e) => toggleGrant(tool, e.target.checked)}
									/>
									<span>{tool}</span>
								</label>
							))}
						</div>
					</div>
				)}

				<div className="bot-draft-inline-revise">
					<input
						type="text"
						value={feedback}
						disabled={busy}
						placeholder={t("agentBotsRevisePlaceholder")}
						onChange={(e) => setFeedback(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter" && !e.nativeEvent.isComposing && feedback.trim()) {
								e.preventDefault();
								void handleRevise();
							}
						}}
					/>
					<button type="button" disabled={busy || !feedback.trim()} onClick={() => void handleRevise()}>
						{t("agentBotsReviseBtn")}
					</button>
				</div>
			</InlineToolCard>

			{drawerOpen &&
				createPortal(
					<dialog
						ref={drawerRef}
						className="dc-bot-drawer"
						aria-label={t("agentBotsInlineTitle")}
						onCancel={(event) => {
							event.preventDefault();
							if (!busy && !modelOpen) setDrawerOpen(false);
						}}
						onClick={(event) => {
							if (event.target !== event.currentTarget || busy) return;
							const bounds = event.currentTarget.getBoundingClientRect();
							if (
								event.clientX < bounds.left ||
								event.clientX > bounds.right ||
								event.clientY < bounds.top ||
								event.clientY > bounds.bottom
							) {
								setDrawerOpen(false);
							}
						}}
					>
						<form
							className="dc-bot-editor"
							onSubmit={(event) => {
								event.preventDefault();
								void handleApprove();
							}}
						>
							<BotEditorForm
								variant="dialog"
								value={form}
								onChange={(next) => {
									dirtyRef.current = true;
									setForm(next);
								}}
								options={options}
								optionsLoading={optionsLoading}
								optionsError={optionsError}
								onReloadOptions={reloadOptions}
								busy={busy}
								baseCwd={options?.defaultCwd || form.cwd}
								modelPortalTarget={drawerRef.current ?? document.body}
								modelOpen={modelOpen}
								onModelOpenChange={setModelOpen}
								dialogChrome={{
									railHeader: (
										<div className="dc-bot-b-badge">
											<span className="dc-bot-avatar" aria-hidden="true">
												{form.name.slice(0, 2).toUpperCase() || "B"}
											</span>
											<div>
												<h3>{form.name || t("localBotCreate")}</h3>
												<small>{t("agentBotsTriggerOnDemand")}</small>
											</div>
										</div>
									),
									railFooter: null,
									closeButton: (
										<button
											className="dc-button dc-bot-drawer-close"
											type="button"
											aria-label={t("localBotCancel")}
											disabled={busy}
											onClick={() => {
												setDrawerOpen(false);
												setModelOpen(false);
											}}
										>
											×
										</button>
									),
									errorBanner: error ? (
										<p className="dc-bot-error" role="alert">
											{error}
										</p>
									) : undefined,
									footer: (
										<>
											<button
												className="dc-button"
												type="button"
												disabled={busy}
												onClick={() => {
													setDrawerOpen(false);
													setModelOpen(false);
												}}
											>
												{t("localBotCancel")}
											</button>
											<button type="submit" className="dc-button dc-bot-save" disabled={!ready || busy}>
												{busy ? t("agentBotsApproving") : t("agentBotsApprove")}
											</button>
										</>
									),
								}}
							/>
						</form>
					</dialog>,
					document.body,
				)}
		</>
	);
}
