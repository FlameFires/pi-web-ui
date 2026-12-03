import { requestJson } from "./api-client";
import type { SavedCustomCli } from "./types";

/**
 * 「我的 CLI」客户端：`/api/custom-clis` 是唯一读写口（服务端单源 `server/custom-cli-store.ts`）。
 * 这里只做请求封装与失败回执，不缓存 —— 下拉每次打开读一次，避免两份清单打架。
 */
interface CliListResponse {
	clis?: SavedCustomCli[];
}

const failure = (error: { serverError?: string; error?: string; code?: string }): Error =>
	new Error(error.serverError || error.error || error.code || "custom cli request failed");

export async function fetchCustomClis(signal?: AbortSignal): Promise<SavedCustomCli[]> {
	const data = await requestJson<CliListResponse>("/api/custom-clis", {
		...(signal ? { signal } : {}),
		errorFor: failure,
	});
	return Array.isArray(data.clis) ? data.clis : [];
}

export async function saveCustomCli(input: {
	id?: string;
	name?: string;
	executable: string;
	args?: string[];
}): Promise<SavedCustomCli[]> {
	const data = await requestJson<CliListResponse>("/api/custom-clis", {
		method: "POST",
		body: input,
		errorFor: failure,
	});
	return Array.isArray(data.clis) ? data.clis : [];
}

export async function deleteCustomCli(id: string): Promise<SavedCustomCli[]> {
	const data = await requestJson<CliListResponse>(`/api/custom-clis/${encodeURIComponent(id)}`, {
		method: "DELETE",
		errorFor: failure,
	});
	return Array.isArray(data.clis) ? data.clis : [];
}
