import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, lstatSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
const json = (rel) => JSON.parse(read(rel));

const cursorHooks = json("cursor/dot-cursor/hooks.json");
assert.equal(cursorHooks.version, 1);
for (const [event, harnessEvent] of [
	["sessionStart", "cursor sessionStart"],
	["beforeSubmitPrompt", "cursor beforeSubmitPrompt"],
	["postToolUse", "cursor postToolUse"],
	["afterFileEdit", "cursor afterFileEdit"],
]) {
	assert.equal(cursorHooks.hooks[event][0].command, `node ./hooks/wiki.mjs ${harnessEvent}`);
}

const claude = json("claude/settings.json");
for (const event of ["SessionStart", "UserPromptSubmit", "PostToolUse"]) {
	const hook = claude.hooks[event][0].hooks[0];
	assert.equal(hook.type, "command");
	assert.equal(hook.command, `bash -c 'exec node "$HOME/.claude/hooks/wiki.mjs" claude ${event}'`);
	assert.equal(hook.timeout, 20);
}
assert.equal(claude.hooks.SessionStart[0].matcher, "startup|resume|clear|compact|fork");

const codex = json("codex/hooks.json");
for (const event of ["SessionStart", "UserPromptSubmit", "PostToolUse"]) {
	const hook = codex.hooks[event][0].hooks[0];
	assert.equal(hook.type, "command");
	assert.equal(hook.command, `bash -c 'exec node "$HOME/.codex/hooks/wiki.mjs" codex ${event}'`);
	assert.equal(hook.additionalContextLimit, 8000);
}
assert.ok(read("codex/harness.toml").includes('[mcp_servers.context7]\nurl = "https://mcp.context7.com/mcp"'));

const opencode = json("opencode/opencode.json");
assert.deepEqual(opencode.plugin, ["./plugins/ssh-agent-bridge.ts", "./plugins/wiki-hooks.ts"]);
assert.equal(opencode.mcp.servers.context7.url, "https://mcp.context7.com/mcp");
assert.equal(opencode.mcp.servers.context7.type, "remote");
assert.equal(json("cursor/dot-cursor/mcp.json.example").mcpServers.context7.url, "https://mcp.context7.com/mcp");
assert.equal(json("claude/mcp.json.example").mcpServers.context7.type, "http");
assert.equal(json("omp/mcp.json").mcpServers.context7.url, "https://mcp.context7.com/mcp");

const plugin = read("opencode/plugins/wiki-hooks.ts");
for (const name of ["chat.message", "command.execute.before", "experimental.chat.system.transform", "tool.execute.after", "experimental.session.compacting"]) {
	assert.ok(plugin.includes(`"${name}"`), name);
}
assert.ok(plugin.includes("hooks/wiki.mjs"));
assert.equal(plugin.includes("qmd embed"), false);

assert.equal(lstatSync(join(root, "claude/skills")).isSymbolicLink(), true);
assert.equal(lstatSync(join(root, "opencode/skills")).isSymbolicLink(), true);
assert.ok(read("claude/skills/review/SKILL.md").includes("Bugbot"));
assert.equal(read("cursor/dot-cursor/rules/shared-machine.mdc"), read("omp/rules/shared-machine.mdc"));
assert.equal(read("cursor/dot-cursor/rules/context-efficiency.mdc"), read("omp/rules/context-efficiency.mdc"));
for (const rel of ["opencode/instructions/shared-machine.md", "claude/AGENTS.md", "codex/AGENTS.md"]) {
	assert.ok(read(rel).includes("Never kill, stop, or restart a process you didn't start."));
	assert.equal(read(rel).includes("## Ports and networking"), false, rel);
}
assert.ok(read("opencode/instructions/context-efficiency.md").includes("about 20–50 lines"));
assert.equal(read("claude/CLAUDE.md").includes("qmd embed"), false);
assert.ok(read("install.sh").includes('link "$HOME/.cursor/hooks"                         "$REPO_DIR/hooks"'));
assert.ok(read("install.sh").includes('link "$HOME/.codex/skills/$skill_name"'));
assert.ok(read("opencode/scripts/link-cursor-skills.sh").includes('"$ROOT/omp/skills"'));
assert.equal(read("install.sh").includes("skills stay empty"), false);

const home = mkdtempSync(join(tmpdir(), "wiki-port-home-"));
const repo = mkdtempSync(join(tmpdir(), "wiki-port-repo-"));
mkdirSync(join(repo, "docs"));
writeFileSync(join(repo, "docs/INDEX.md"), "PORT INDEX");
execFileSync("git", ["-c", "init.defaultBranch=master", "init", "-q"], { cwd: repo });
for (const dir of [".claude", ".codex", ".cursor"]) mkdirSync(join(home, dir));
symlinkSync(join(root, "hooks"), join(home, ".claude/hooks"));
symlinkSync(join(root, "hooks"), join(home, ".codex/hooks"));
symlinkSync(join(root, "hooks"), join(home, ".cursor/hooks"));
mkdirSync(join(home, ".codex/skills/.system"), { recursive: true });
writeFileSync(join(home, ".codex/skills/.system/keep"), "system");
symlinkSync(join(root, "codex/hooks.json"), join(home, ".codex/hooks.json"));

function sh(cmd, extra = {}) {
	return execFileSync("bash", ["-lc", cmd], {
		cwd: extra.cwd || repo,
		env: { ...process.env, HOME: home, WIKI_HOOK_STATE: join(home, "state") },
		input: JSON.stringify({ session_id: extra.session || "port", cwd: repo, source: "startup", ...extra.input }),
		encoding: "utf8",
	});
}

const cursorOut = JSON.parse(sh("node ./hooks/wiki.mjs cursor sessionStart", { cwd: join(home, ".cursor"), session: "c1" }));
assert.equal(cursorOut.additional_context, "PORT INDEX");
const claudeOut = JSON.parse(sh(claude.hooks.SessionStart[0].hooks[0].command, { session: "cl1" }));
assert.equal(claudeOut.hookSpecificOutput.additionalContext, "PORT INDEX");
assert.equal(claudeOut.hookSpecificOutput.hookEventName, "SessionStart");
const codexOut = JSON.parse(sh(codex.hooks.SessionStart[0].hooks[0].command, { session: "cx1" }));
assert.equal(codexOut.hookSpecificOutput.hookEventName, "SessionStart");
assert.equal(codexOut.hookSpecificOutput.additionalContext, "PORT INDEX");

const skillsHome = mkdtempSync(join(tmpdir(), "wiki-skills-home-"));
execFileSync("bash", [join(root, "opencode/scripts/link-cursor-skills.sh")], {
	env: { ...process.env, HOME: skillsHome },
});
const linked = lstatSync(join(skillsHome, ".cursor/skills/review"));
assert.equal(linked.isSymbolicLink(), true);
assert.ok(readFileSync(join(skillsHome, ".cursor/skills/review/SKILL.md"), "utf8").includes("Bugbot"));
mkdirSync(join(skillsHome, ".codex/skills/.system"), { recursive: true });
writeFileSync(join(skillsHome, ".codex/skills/.system/keep"), "system");
execFileSync("bash", ["-c", `
  set -euo pipefail
  root="$1"
  for skill_dir in "$root/omp/skills"/*/; do
    [ -d "$skill_dir" ] || continue
    skill_name="$(basename "$skill_dir")"
    [ "$skill_name" = ".system" ] && continue
    mkdir -p "$HOME/.codex/skills"
    ln -sfn "$skill_dir" "$HOME/.codex/skills/$skill_name"
  done
`, "bash", root], { env: { ...process.env, HOME: skillsHome } });
assert.equal(readFileSync(join(skillsHome, ".codex/skills/.system/keep"), "utf8"), "system");
assert.equal(lstatSync(join(skillsHome, ".codex/skills/review")).isSymbolicLink(), true);

execFileSync("bash", ["-n", join(root, "install.sh")]);
execFileSync(process.execPath, ["--experimental-strip-types", "--check", join(root, "opencode/plugins/wiki-hooks.ts")]);

console.log("port wiring: cursor, claude, codex commands and skill links ok");
