// Test for the omp extension. Loads it the way omp does, with a stand-in for the extension API, and
// calls its tool_call handler on throwaway iOS projects. Run with: node agent-os/omp/app-store-compliance-guard-test.mjs
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import extension from "./app-store-compliance-guard.mjs";

let pass = 0;
let fail = 0;
const ok = name => {
	pass++;
	console.log(`PASS  ${name}`);
};
const bad = (name, detail) => {
	fail++;
	console.log(`FAIL  ${name}${detail ? ` (${detail})` : ""}`);
};

const handlers = [];
extension({ on: (event, handler) => event === "tool_call" && handlers.push(handler) });
if (handlers.length !== 1) bad("registers one tool_call handler", `got ${handlers.length}`);
else ok("registers one tool_call handler");
const callTool = (toolName, input, cwd) => handlers[0]({ toolName, input }, { cwd });

// The same fixtures as mk_ios_bad and mk_ios_clean in agent-os/hooks/app-store-compliance-guard-test.sh.
const project = files => {
	const dir = mkdtempSync(path.join(os.tmpdir(), "ascg-omp-"));
	for (const [name, text] of Object.entries(files)) {
		mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
		writeFileSync(path.join(dir, name), text);
	}
	return dir;
};
const badApp = project({
	"App/Info.plist": "<plist><dict></dict></plist>",
	"App/X.swift":
		'import CoreLocation\nclass A { func signIn(){} func createAccount(){} }\nlet m=CLLocationManager()\nlet u="https://staging.example.com"\nimport Stripe\n',
});
const cleanApp = project({
	"App/Info.plist":
		"<plist><dict><key>NSCameraUsageDescription</key><string>Scan receipts to log expenses</string><key>NSLocationWhenInUseUsageDescription</key><string>Show nearby stores on the map</string><key>ITSAppUsesNonExemptEncryption</key><false/></dict></plist>",
	"App/PrivacyInfo.xcprivacy":
		'<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict/></plist>',
	"App/X.swift":
		'import StoreKit\nimport CoreLocation\nimport AVFoundation\nclass A { func signIn(){} func createAccount(){} func deleteAccount(){} func restorePurchases(){} }\nlet dev=AVCaptureDevice.default(for:.video)\nlet m=CLLocationManager()\nlet p="https://api.realbackend.io"\nlet policy="https://realbackend.io/privacy-policy"\nlet prod:SKProduct?=nil\n',
});
const submit = "xcrun altool --upload-app -f App.ipa -t ios";

try {
	let r = await callTool("bash", { command: submit }, badApp);
	if (r?.block === true && /BLOCKED/.test(r.reason)) ok("blocks a submit from a project with a critical risk");
	else bad("blocks a submit from a project with a critical risk", JSON.stringify(r)?.slice(0, 200));

	r = await callTool("bash", { command: submit, cwd: path.basename(badApp) }, path.dirname(badApp));
	if (r?.block === true) ok("scans the folder named by the bash cwd argument");
	else bad("scans the folder named by the bash cwd argument", JSON.stringify(r)?.slice(0, 200));

	r = await callTool("bash", { command: submit }, cleanApp);
	if (r === undefined) ok("lets a submit through from a clean project");
	else bad("lets a submit through from a clean project", JSON.stringify(r)?.slice(0, 200));

	r = await callTool("bash", { command: "ls -la && git status" }, badApp);
	if (r === undefined) ok("lets an everyday command through");
	else bad("lets an everyday command through", JSON.stringify(r)?.slice(0, 200));

	r = await callTool("edit", { command: submit, path: "notes.md" }, badApp);
	if (r === undefined) ok("ignores tools other than bash");
	else bad("ignores tools other than bash", JSON.stringify(r)?.slice(0, 200));

	process.env.APP_STORE_GUARD_OK = "1";
	r = await callTool("bash", { command: submit }, badApp);
	delete process.env.APP_STORE_GUARD_OK;
	if (r === undefined) ok("APP_STORE_GUARD_OK=1 overrides a block");
	else bad("APP_STORE_GUARD_OK=1 overrides a block", JSON.stringify(r)?.slice(0, 200));
} finally {
	rmSync(badApp, { recursive: true, force: true });
	rmSync(cleanApp, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
