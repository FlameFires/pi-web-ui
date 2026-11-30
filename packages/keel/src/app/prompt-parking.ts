import type { TransportPort } from "../contracts/ports.js";

/** 每个对话最多攒这么多条压缩期排队消息。 */
const MAX_PARKED = 64;

/**
 * 压缩期间用户发来的消息（#1048）：门关时只在这里排队，压缩结束由 `take` 一次性取走
 * （多条合并成一条）。只管排队与回执，真正投递仍走运行时的唯一喂轮出口。
 */
export class PromptParking {
	private readonly queues = new Map<string, string[]>();

	park(conversationId: string, text: string, transport: TransportPort): void {
		const queue = this.queues.get(conversationId) ?? [];
		if (queue.length >= MAX_PARKED) {
			transport.send({
				type: "notice",
				level: "warning",
				text: "对话待发消息积压过多，这条没有排队。",
				textEn: "Too many pending messages for this conversation; this one was not queued.",
			});
			return;
		}
		this.queues.set(conversationId, [...queue, text]);
		// 前端回显气泡据此不再按 TTL 回收（#1049）。
		transport.send({ type: "prompt_queued", conversationId, text });
		transport.send({
			type: "notice",
			level: "info",
			text: "上下文压缩进行中：消息已排队，压缩结束后会自动发送。",
			textEn: "Context compaction in progress: message queued and will be sent when it finishes.",
		});
	}

	take(conversationId: string): string | undefined {
		const queue = this.queues.get(conversationId);
		this.queues.delete(conversationId);
		return queue?.length ? queue.join("\n\n") : undefined;
	}
}

/** SDK 在压缩期间拒绝提交提示词时抛的错。 */
export function isCompactionRejection(error: unknown): boolean {
	return /compaction is in progress/i.test(error instanceof Error ? error.message : String(error ?? ""));
}
