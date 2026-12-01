import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const filters = process.argv.slice(2);
const specs = readdirSync(here)
	.filter((f) => /^\d{2}-.*\.mjs$/.test(f))
	.sort()
	.filter((f) => filters.length === 0 || filters.some((q) => f.includes(q)));

if (specs.length === 0) {
	console.error("No matching specs in tests/e2e-ui/");
	process.exit(1);
}

const results = [];
for (const spec of specs) {
	console.log(`\n▶ ${spec}`);
	const res = spawnSync(process.execPath, [join(here, spec)], { stdio: "inherit" });
	results.push({ spec, code: res.status ?? 1 });
}

console.log("\n=== UI E2E Summary ===");
for (const r of results) {
	console.log(`  ${r.code === 0 ? "PASS" : "FAIL"}  ${r.spec}`);
}
process.exit(results.every((r) => r.code === 0) ? 0 : 1);
