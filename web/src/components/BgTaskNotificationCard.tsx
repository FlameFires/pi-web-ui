import { useState } from "react";
import { FiCheckCircle, FiChevronDown, FiChevronRight, FiCopy, FiFileText } from "react-icons/fi";
import type { BgTaskEntry } from "../bg-task-entry";
import { bgTaskStatusDotClass, bgTaskStatusKey } from "../bg-task-entry";
import { openFilePreview } from "../file-preview-bridge";
import { useT } from "../i18n";
import { useCopyFeedback } from "../use-copy-feedback";

function formatDurationMs(startedAt?: number, endedAt?: number): string | null {
	if (!startedAt || !endedAt || endedAt < startedAt) return null;
	const ms = endedAt - startedAt;
	if (ms < 1000) return `${ms}ms`;
	const sec = ms / 1000;
	return sec < 60 ? `${sec.toFixed(1)}s` : `${Math.floor(sec / 60)}m${Math.round(sec % 60)}s`;
}

/**
 * `background-task-notification` 的聊天卡片（终端回执样式）：
 * 顶部微缩元数据栏（状态胶囊 + 任务名/ID + 耗时/退出码 + 快捷操作），
 * 主体展示命令与可点击预览的输出路径；展开才显示 summary/guidance 原文。
 * 数据由 `bg-task-notification` 归一，这里只负责长什么样。
 */
export function BgTaskNotificationCard({ task }: { task: BgTaskEntry }) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const { copied, copy } = useCopyFeedback({ duration: 1200 });
	const statusLabel = t(bgTaskStatusKey(task.status));
	const duration = formatDurationMs(task.startedAt, task.endedAt);
	const showSeparateName = Boolean(task.name && task.name !== task.command);
	const detailLines: { label: string; value: string }[] = [];
	if (task.summary) detailLines.push({ label: t("bgTaskSummary"), value: task.summary });
	if (task.guidance) detailLines.push({ label: t("bgTaskGuidance"), value: task.guidance });

	const openOutput = () => {
		if (!task.outputPath) return;
		openFilePreview({ path: task.outputPath, name: task.outputPath.split(/[\\/]/).pop() || task.name });
	};

	return (
		<div className={`bgn bgn-${task.status}`} data-bg-task-id={task.id}>
			<div className="bgn-bar">
				<div className="bgn-bar-left">
					<span className={`bgn-status ${task.status}`}>
						<span className={bgTaskStatusDotClass(task.status)} aria-hidden />
						{statusLabel}
					</span>
					{showSeparateName && (
						<span className="bgn-name" title={task.name}>
							{task.name}
						</span>
					)}
					<span className="bgn-id">{task.id}</span>
					{duration && <span className="bgn-duration">{duration}</span>}
					{task.exitCode !== undefined && task.status !== "completed" && (
						<span className="bgn-exit">{t("exitCode", { code: task.exitCode })}</span>
					)}
				</div>
				<div className="bgn-actions">
					{detailLines.length > 0 && (
						<button
							type="button"
							className="bgn-toggle"
							aria-expanded={open}
							title={open ? t("collapseMsg") : t("expandMsg")}
							onClick={() => setOpen((v) => !v)}
						>
							<span className="bgn-caret" aria-hidden>
								{open ? <FiChevronDown /> : <FiChevronRight />}
							</span>
						</button>
					)}
					{task.outputPath && (
						<>
							<button
								type="button"
								className="bgn-action-btn"
								title={`${t("bgTaskOpenOutput")}\n${task.outputPath}`}
								aria-label={t("bgTaskOpenOutput")}
								onClick={openOutput}
							>
								<FiFileText />
							</button>
							<button
								type="button"
								className="bgn-copy"
								title={copied ? t("copied") : t("bgTaskCopyPath")}
								aria-label={copied ? t("copied") : t("bgTaskCopyPath")}
								onClick={() => {
									void copy(task.outputPath);
								}}
							>
								{copied ? <FiCheckCircle /> : <FiCopy />}
							</button>
						</>
					)}
				</div>
			</div>
			{(task.command || task.outputPath || task.error) && (
				<div className="bgn-body">
					{task.command && (
						<div className="bgn-command" title={task.command}>
							<span className="bgn-prompt" aria-hidden>
								$
							</span>
							<code>{task.command}</code>
						</div>
					)}
					{task.outputPath && (
						<div className="bgn-output">
							<button
								type="button"
								className="bgn-path"
								title={`${t("bgTaskOpenOutput")}\n${task.outputPath}`}
								onClick={openOutput}
							>
								{task.outputPath}
							</button>
						</div>
					)}
					{task.error && <pre className="bgn-error">{task.error}</pre>}
				</div>
			)}
			{open && detailLines.length > 0 && (
				<div className="bgn-detail">
					{detailLines.map((line) => (
						<div key={line.label} className="bgn-detail-row">
							<span className="bgn-detail-label">{line.label}</span>
							<span className="bgn-detail-value">{line.value}</span>
						</div>
					))}
				</div>
			)}
		</div>
	);
}
