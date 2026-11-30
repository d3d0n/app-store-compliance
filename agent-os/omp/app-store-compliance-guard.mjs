// App Store Compliance Playbook guard for omp (oh-my-pi). An omp extension, declared in package.json,
// that runs the guard before every bash tool call, the way Claude Code runs it as a PreToolUse hook.
// The guard returns at once for anything that is not a store submit, and blocks a submit while a
// critical rejection risk stands. APP_STORE_GUARD_OK=1 in the environment overrides a block.
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const GUARD = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "hooks", "app-store-compliance-guard.sh");
// The Claude Code hook gets the same budget in .claude-plugin/plugin.json.
const TIMEOUT_MS = 120_000;

// Feeds the guard the hook payload it already reads for other tools. "bash" is on its list of shell
// tool names, and cwd names the folder the command runs in, which is the app the guard scans. The
// guard itself starts in the session folder, which always exists, so a bad cwd is the guard's to report.
function runGuard(command, cwd, sessionDir) {
	return new Promise(resolve => {
		let stderr = "";
		const child = spawn("bash", [GUARD], { cwd: sessionDir, stdio: ["pipe", "ignore", "pipe"] });
		child.stderr.on("data", chunk => {
			stderr += chunk;
		});
		// On TERM the guard flushes its partial report to stderr and exits 143, which counts as a block.
		const timer = setTimeout(() => child.kill("SIGTERM"), TIMEOUT_MS);
		child.on("error", error => {
			clearTimeout(timer);
			resolve({ code: null, stderr: String(error) });
		});
		child.on("close", code => {
			clearTimeout(timer);
			resolve({ code, stderr });
		});
		child.stdin.on("error", () => {});
		child.stdin.end(JSON.stringify({ tool_name: "bash", tool_input: { command }, cwd }));
	});
}

/** @param {import("@oh-my-pi/pi-coding-agent").ExtensionAPI} pi */
export default function appStoreComplianceGuard(pi) {
	pi.on("tool_call", async (event, ctx) => {
		if (event.toolName !== "bash") return undefined;
		const { command, cwd } = event.input ?? {};
		if (typeof command !== "string" || command.trim() === "") return undefined;
		const base = ctx?.cwd || process.cwd();
		const dir = typeof cwd === "string" && cwd !== "" ? path.resolve(base, cwd) : base;
		const run = await runGuard(command, dir, base);
		// Exit 2 is the guard's block. Anything else lets the command through, as the guard does for a
		// folder it could not check, so a missing bash or an unreadable folder never stops unrelated work.
		if (run.code === 2 || run.code === 143) {
			return { block: true, reason: run.stderr.trim() || "App Store Compliance Guard blocked this submit." };
		}
		return undefined;
	});
}
