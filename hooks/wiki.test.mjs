import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, chmodSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, "wiki.mjs");
const root = mkdtempSync(join(tmpdir(), "wiki-hook-"));
const other = mkdtempSync(join(tmpdir(), "wiki-hook-other-"));
const state = mkdtempSync(join(tmpdir(), "wiki-hook-state-"));
mkdirSync(join(root, "docs/adr"), { recursive: true });
mkdirSync(join(other, "docs"), { recursive: true });
writeFileSync(join(root, "docs/INDEX.md"), "INDEX BODY " + "x".repeat(9000));
writeFileSync(join(root, "docs/adr/0001-choice.md"), "ADR BODY");
writeFileSync(join(root, "CONTEXT.md"), "GLOSSARY");
writeFileSync(join(root, "src-note.md"), "NOT WIKI");
writeFileSync(join(other, "docs/INDEX.md"), "OTHER INDEX");

const git = (args, cwd = root) => new Promise((d, j) => execFile("git", args, { cwd }, (e) => (e ? j(e) : d())));
await git(["init"]);
await git(["add", "."]);
await git(["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-m", "init"]);
writeFileSync(join(root, "docs/adr/0001-choice.md"), "ADR BODY changed");
writeFileSync(join(root, "CONTEXT.md"), "GLOSSARY changed");
writeFileSync(join(root, "src-note.md"), "NOT WIKI changed");

const qmdBin = join(root, "bin");
mkdirSync(qmdBin);
const qmdLog = join(root, "qmd.log");
writeFileSync(join(qmdBin, "qmd"), `#!/bin/sh\necho "$1" >> "${qmdLog}"\n`);
chmodSync(join(qmdBin, "qmd"), 0o755);

function run(harness, event, input, env = {}) {
	return new Promise((resolve, reject) => {
		const child = execFile(process.execPath, [script, harness, event], {
			cwd: root,
			env: { ...process.env, PATH: `${qmdBin}:${process.env.PATH}`, WIKI_HOOK_STATE: state, ...env },
		}, (err, stdout, stderr) => {
			if (err) reject(new Error(stderr || stdout || err.message));
			else resolve(JSON.parse(stdout));
		});
		child.stdin.end(typeof input === "string" ? input : JSON.stringify(input));
	});
}

const omp = readFileSync(join(here, "../omp/extensions/wiki-hooks.ts"), "utf8");
const hook = readFileSync(script, "utf8");
for (const name of ["INDEX_CAP = 8_000", "FILE_CAP = 12_000", "TOTAL_CAP = 12_000"]) {
	assert.ok(omp.includes(name), name);
	assert.ok(hook.includes(name), name);
}
assert.ok(hook.includes('new Set(["review"])'));
assert.equal(hook.includes("qmd embed"), false);

const session = "sess-1";
const cursorStart = await run("cursor", "sessionStart", { session_id: session, workspace_roots: [root] });
assert.equal(typeof cursorStart.additional_context, "string");
assert.ok(cursorStart.additional_context.startsWith("INDEX BODY"));
assert.ok(cursorStart.additional_context.endsWith("[truncated]"));
assert.ok(cursorStart.additional_context.length <= 8000);
assert.equal("hookSpecificOutput" in cursorStart, false);

const cursorAgain = await run("cursor", "sessionStart", { session_id: session, workspace_roots: [root] });
assert.deepEqual(cursorAgain, {});

const otherDir = await run("cursor", "sessionStart", { session_id: session, cwd: other });
assert.equal(otherDir.additional_context, "OTHER INDEX");

const claudeStart = await run("claude", "SessionStart", { session_id: "claude-1", cwd: root, source: "startup" });
assert.equal(claudeStart.hookSpecificOutput.hookEventName, "SessionStart");
assert.ok(claudeStart.hookSpecificOutput.additionalContext.startsWith("INDEX BODY"));
assert.equal(claudeStart.additionalContext, undefined);
assert.equal(claudeStart.additional_context, undefined);

const resumed = await run("claude", "SessionStart", { session_id: "claude-1", cwd: root, source: "resume" });
assert.deepEqual(resumed, {});
const compacted = await run("claude", "SessionStart", { session_id: "claude-1", cwd: root, source: "compact" });
assert.ok(compacted.hookSpecificOutput.additionalContext.startsWith("INDEX BODY"));

const codexStart = await run("codex", "SessionStart", { session_id: "codex-1", cwd: root, source: "startup" });
assert.equal(codexStart.hookSpecificOutput.hookEventName, "SessionStart");
assert.ok(codexStart.hookSpecificOutput.additionalContext.includes("INDEX BODY"));

const prompt = await run("cursor", "beforeSubmitPrompt", { conversation_id: "sess-2", cwd: root, prompt: "/review the diff" });
assert.equal(prompt.continue, true);
assert.ok(prompt.additional_context.includes("docs/adr/0001-choice.md"));
assert.ok(prompt.additional_context.includes("ADR BODY changed"));
assert.ok(prompt.additional_context.includes("CONTEXT.md"));
assert.ok(prompt.additional_context.includes("GLOSSARY changed"));
assert.equal(prompt.additional_context.includes("NOT WIKI"), false);
assert.equal(prompt.hookSpecificOutput.hookEventName, "UserPromptSubmit");
assert.equal(prompt.hookSpecificOutput.additionalContext, prompt.additional_context);

const skip = await run("claude", "UserPromptSubmit", { session_id: "claude-2", cwd: root, prompt: "hello" });
assert.deepEqual(skip, {});
const notCommand = await run("claude", "UserPromptSubmit", { session_id: "claude-2", cwd: root, prompt: "please review this" });
assert.deepEqual(notCommand, {});

const claudeReview = await run("claude", "UserPromptSubmit", { session_id: "claude-2", cwd: root, prompt: "/skill:review" });
assert.equal(claudeReview.hookSpecificOutput.hookEventName, "UserPromptSubmit");
assert.ok(claudeReview.hookSpecificOutput.additionalContext.includes("ADR BODY changed"));
const again = await run("claude", "UserPromptSubmit", { session_id: "claude-2", cwd: root, prompt: "/review" });
assert.deepEqual(again, {});

const skill = await run("codex", "PostToolUse", {
	session_id: "codex-2",
	cwd: root,
	tool_name: "Read",
	tool_input: { path: "skill://review" },
});
assert.equal(skill.hookSpecificOutput.hookEventName, "PostToolUse");
assert.ok(skill.hookSpecificOutput.additionalContext.includes("ADR BODY changed"));

const skillFile = await run("cursor", "postToolUse", {
	conversation_id: "sess-skill-file",
	cwd: root,
	tool_name: "Read",
	tool_input: { path: "/tmp/skills/review/SKILL.md" },
});
assert.ok(skillFile.additional_context.includes("ADR BODY changed"));

writeFileSync(join(root, "docs/adr/0002-big.md"), "Y".repeat(20_000));
const capped = await run("cursor", "beforeSubmitPrompt", { conversation_id: "sess-cap", cwd: root, prompt: "/review" });
assert.ok(capped.additional_context.length <= 10_000);
assert.ok(capped.additional_context.endsWith("[truncated]"));
const claudeCap = await run("claude", "UserPromptSubmit", { session_id: "claude-cap", cwd: root, prompt: "/review" });
assert.ok(claudeCap.hookSpecificOutput.additionalContext.length > 10_000);
assert.ok(claudeCap.hookSpecificOutput.additionalContext.length <= 12_000);

const wrote = await run("cursor", "afterFileEdit", {
	conversation_id: "sess-3",
	workspace_roots: [root],
	file_path: join(root, "docs/adr/0001-choice.md"),
});
assert.deepEqual(wrote, {});
assert.equal(readFileSync(qmdLog, "utf8").trim(), "update");

const plain = await run("cursor", "postToolUse", {
	conversation_id: "sess-plain",
	cwd: root,
	tool_name: "Write",
	tool_input: { path: "src-note.md" },
});
assert.deepEqual(plain, {});
assert.equal(readFileSync(qmdLog, "utf8").trim(), "update");

const failed = await run("claude", "PostToolUse", {
	session_id: "claude-err",
	cwd: root,
	tool_name: "Write",
	is_error: true,
	tool_input: { path: "docs/adr/0001-choice.md" },
});
assert.deepEqual(failed, {});
assert.equal(readFileSync(qmdLog, "utf8").trim(), "update");

const patch = await run("codex", "PostToolUse", {
	session_id: "codex-patch",
	cwd: root,
	tool_name: "apply_patch",
	tool_input: { input: "*** Update File: docs/adr/0001-choice.md\n@@\n" },
});
assert.deepEqual(patch, {});
assert.equal(readFileSync(qmdLog, "utf8").trim().split("\n").length, 2);

const noQmd = await run("cursor", "afterFileEdit", {
	conversation_id: "sess-noqmd",
	cwd: root,
	file_path: join(root, "CONTEXT.md"),
}, { PATH: "/usr/bin:/bin" });
assert.deepEqual(noQmd, {});

const opencode = await run("opencode", "system", { sessionID: "oc-1", cwd: root, prompt: "/review" });
assert.ok(opencode.context.startsWith("INDEX BODY"));
assert.ok(opencode.context.includes("ADR BODY changed"));
assert.equal(opencode.additional_context, undefined);
const opencodeAgain = await run("opencode", "system", { sessionID: "oc-1", cwd: root, prompt: "/review" });
assert.deepEqual(opencodeAgain, {});

const bad = await run("cursor", "sessionStart", "{");
assert.deepEqual(bad, {});
const unknown = await run("nope", "sessionStart", {});
assert.deepEqual(unknown, {});

console.log("wiki hook contract: cursor, claude, codex, opencode ok");
