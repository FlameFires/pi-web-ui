import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "../../server/markers/index.js";
import type { ServerMessage } from "../../server/protocol.js";
import { BaseAgentDriver, type AgentCapabilities, type AgentEventSink } from "../../server/universal/driver-base.js";
import { UniversalAgentService } from "../../server/universal/universal-service.js";
import { foldSnapshotFrames } from "../helpers/snapshot-frames.js";

class PlanEmittingDriver extends BaseAgentDriver {
	readonly id = "claude";
	readonly name = "Claude Code";
	readonly capabilities: AgentCapabilities = {};

	async createSession(): Promise<string> {
		return "driver-sess-1";
	}

	async resumeSession(sessionId: string): Promise<void> {
		void sessionId;
	}

	async sendPrompt(_prompt: string, _attachments: unknown, sink: AgentEventSink): Promise<void> {
		sink.onSessionStarted?.("driver-sess-1");
		sink.onPlanUpdate?.([
			{ id: "1", content: "Read files", status: "done" },
			{ id: "2", content: "Wire plan store", status: "in_progress" },
			{ id: "3", content: "Verify tests", status: "pending" },
		]);
		sink.onTextDelta("Plan ready.");
		sink.onTurnComplete();
	}

	async abort(): Promise<void> {}

	async dispose(): Promise<void> {}
}

describe("UniversalSession 计划显示与交互", () => {
	let tempDir: string;
	let workspaceDir: string;

	beforeEach(() => {
		tempDir = mkdtempSync(join(tmpdir(), "pi-universal-plan-"));
		workspaceDir = join(tempDir, "workspace");
		mkdirSync(workspaceDir, { recursive: true });
	});

	afterEach(() => {
		if (existsSync(tempDir)) {
			rmSync(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
		}
	});

	it("receives onPlanUpdate, emits plan_updated + snapshot.plan, persists, and supports step edits", async () => {
		const service = new UniversalAgentService({
			cwd: workspaceDir,
			dataDir: tempDir,
			engine: "claude",
			driverFactory: (cwd) => new PlanEmittingDriver(cwd),
		});

		const messages: ServerMessage[] = [];
		const session = await service.attach("client-1", (msg) => messages.push(msg));
		await session.prompt("make a plan");

		const planUpdatedFrames = messages.filter(
			(m): m is Extract<ServerMessage, { type: "plan_updated" }> => m.type === "plan_updated",
		);
		expect(planUpdatedFrames.length).toBeGreaterThanOrEqual(1);
		const lastPlan = planUpdatedFrames.at(-1)!.plan;
		expect(lastPlan?.steps).toEqual([
			{ id: "1", content: "Read files", status: "done" },
			{ id: "2", content: "Wire plan store", status: "in_progress" },
			{ id: "3", content: "Verify tests", status: "pending" },
		]);
		expect(lastPlan?.activeStepId).toBe("2");

		const latestState = foldSnapshotFrames(messages);
		expect(latestState?.plan?.steps).toHaveLength(3);
		expect(latestState?.plan?.activeStepId).toBe("2");

		session.updatePlanStep?.("2", { status: "done" });
		session.addPlanStep?.({ id: "4", content: "Final check", status: "pending" }, "3");
		session.deletePlanStep?.("1");

		const editedState = foldSnapshotFrames(messages);
		expect(editedState?.plan?.steps).toEqual([
			{ id: "2", content: "Wire plan store", status: "done" },
			{ id: "3", content: "Verify tests", status: "pending" },
			{ id: "4", content: "Final check", status: "pending" },
		]);

		// Flush async disk write by waiting a tick and verifying plans-claude.json
		await new Promise((r) => setTimeout(r, 50));
		const persistedPath = join(tempDir, "plans-claude.json");
		expect(existsSync(persistedPath)).toBe(true);
		const persisted = JSON.parse(readFileSync(persistedPath, "utf8")) as Record<string, { steps: unknown[] }>;
		const convId = latestState!.conversationId!;
		expect(persisted[convId]?.steps).toHaveLength(3);

		await session.deleteSession(convId);
		const afterDeleteState = foldSnapshotFrames(messages);
		expect(afterDeleteState?.plan ?? null).toBeNull();

		await service.disposeAll();
	});
});
