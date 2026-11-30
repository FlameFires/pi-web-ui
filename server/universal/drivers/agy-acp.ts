import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import type { SpawnedChild } from "../../spawn-child.js";

interface PendingRequest {
	resolve: (value: any) => void;
	reject: (error: Error) => void;
	timer?: ReturnType<typeof setTimeout>;
}

export interface AgyServerRequest {
	id: string | number;
	method: string;
	params: Record<string, any>;
}

export interface AgyNotification {
	method: string;
	params: Record<string, any>;
}

export class AgyAcpServer {
	private readonly pending = new Map<string | number, PendingRequest>();
	private readonly questionControllers = new Set<AbortController>();
	private readonly questionRequests = new Set<Promise<unknown>>();
	private nextId = 1;
	private buffer = "";
	private closed = false;
	private lastError?: Error;
	private stderr = "";
	private readonly decoder = new StringDecoder("utf8");
	readonly closedPromise: Promise<void>;
	private resolveClosed!: () => void;

	constructor(
		readonly child: ChildProcessWithoutNullStreams,
		private readonly spawned: SpawnedChild,
		private readonly onNotification: (notification: AgyNotification) => void,
		private readonly onRequest: (request: AgyServerRequest) => Promise<unknown>,
	) {
		this.closedPromise = new Promise<void>((resolve) => {
			this.resolveClosed = resolve;
		});
		child.stdin.on("error", (error) => this.close(error));
		child.stdout.on("data", (chunk: Buffer) => this.read(chunk));
		child.stderr.on("data", (chunk: Buffer) => {
			if (!this.closed) this.stderr = (this.stderr + chunk.toString()).slice(-8000);
		});
		child.on("error", (error) => this.close(error));
		child.on("close", (code) => this.close(new Error(`Agy ACP exited before completion (${code})`)));
	}

	get closeError(): Error | undefined {
		return this.lastError;
	}

	async initialize(): Promise<void> {
		await this.request("initialize", {
			protocolVersion: 1,
			clientCapabilities: { elicitation: { form: true } },
			clientInfo: { name: "keel", title: "Keel", version: "1.0.0" },
		});
		this.send({ method: "initialized" });
	}

	request<T = any>(method: string, params: unknown, timeoutMs = 30_000): Promise<T> {
		if (this.closed) return Promise.reject(this.closeError ?? new Error("Agy ACP is closed"));
		const id = this.nextId++;
		return new Promise<T>((resolve, reject) => {
			const timer =
				timeoutMs > 0
					? setTimeout(() => {
							this.pending.delete(id);
							reject(new Error(`Agy ACP request timed out: ${method}`));
						}, timeoutMs)
					: undefined;
			timer?.unref();
			this.pending.set(id, { resolve, reject, timer });
			if (!this.send({ id, method, params })) {
				this.pending.delete(id);
				if (timer) clearTimeout(timer);
				reject(new Error("Agy ACP stdin is closed"));
			}
		});
	}

	respond(id: string | number, result: unknown): void {
		this.send({ id, result });
	}

	respondError(id: string | number, message: string): void {
		this.send({ id, error: { code: -32000, message } });
	}

	createQuestionController(): AbortController {
		const controller = new AbortController();
		this.questionControllers.add(controller);
		controller.signal.addEventListener("abort", () => this.questionControllers.delete(controller), { once: true });
		return controller;
	}

	finishQuestionController(controller: AbortController): void {
		this.questionControllers.delete(controller);
	}

	abortQuestions(): void {
		for (const controller of this.questionControllers) controller.abort();
		this.questionControllers.clear();
	}

	async settleQuestions(): Promise<void> {
		this.abortQuestions();
		await Promise.allSettled(this.questionRequests);
	}

	async cancel(sessionId: string): Promise<void> {
		await this.request("session/cancel", { sessionId }, 2000).catch(() => undefined);
	}

	async stop(): Promise<void> {
		if (!this.closed) {
			try {
				this.child.stdin.end();
			} catch {}
			try {
				await Promise.race([
					this.spawned.stop({ timeoutMs: 3000 }),
					new Promise<void>((resolve) => {
						const timer = setTimeout(resolve, 3000);
						timer.unref();
					}),
				]);
			} finally {
				this.close(new Error("Agy ACP stopped"));
			}
		}
		await this.closedPromise;
	}

	close(error?: Error): void {
		if (this.closed) return;
		this.closed = true;
		this.lastError = error ?? new Error(this.stderr.trim() || "Agy ACP closed");
		this.abortQuestions();
		for (const entry of this.pending.values()) {
			if (entry.timer) clearTimeout(entry.timer);
			entry.reject(this.lastError);
		}
		this.pending.clear();
		this.resolveClosed();
	}

	private send(message: Record<string, unknown>): boolean {
		if (this.closed || this.child.stdin.destroyed || this.child.stdin.writableEnded) return false;
		try {
			this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`, () => {});
			return true;
		} catch {
			return false;
		}
	}

	private read(chunk: Buffer): void {
		if (this.closed) return;
		try {
			this.buffer += this.decoder.write(chunk);
			if (this.buffer.length > 8 * 1024 * 1024) throw new Error("Agy ACP event exceeds limit");
			let newline: number;
			while ((newline = this.buffer.indexOf("\n")) >= 0) {
				const line = this.buffer.slice(0, newline);
				this.buffer = this.buffer.slice(newline + 1);
				this.handle(line);
			}
		} catch (error) {
			this.close(error instanceof Error ? error : new Error(String(error)));
		}
	}

	private handle(line: string): void {
		if (!line.trim()) return;
		let message: Record<string, any>;
		try {
			message = JSON.parse(line);
		} catch {
			throw new Error("Invalid Agy ACP JSON-RPC message");
		}
		if (message.id !== undefined && message.method === undefined) {
			const entry = this.pending.get(message.id);
			if (!entry) return;
			this.pending.delete(message.id);
			if (entry.timer) clearTimeout(entry.timer);
			if (message.error) entry.reject(new Error(message.error.message ?? "Agy ACP request failed"));
			else entry.resolve(message.result);
			return;
		}
		if (typeof message.method !== "string") return;
		const params = message.params && typeof message.params === "object" ? message.params : {};
		if (message.id !== undefined) {
			const handling = this.onRequest({ id: message.id, method: message.method, params }).then(
				(result) => this.respond(message.id, result),
				(error) =>
					this.respondError(message.id, error instanceof Error ? error.message : "Unsupported Agy ACP request"),
			);
			if (message.method === "elicitation/create") {
				this.questionRequests.add(handling);
				void handling.then(() => this.questionRequests.delete(handling));
			}
		} else {
			this.onNotification({ method: message.method, params });
		}
	}
}
