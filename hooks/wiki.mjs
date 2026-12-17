#!/usr/bin/env node
/**
 * Wiki hook for Cursor (IDE and CLI), Claude Code, Codex, and OpenCode.
 * Same behavior as omp/extensions/wiki-hooks.ts:
 * once per directory, inject docs/INDEX.md; on /review, inject wiki pages
 * the diff touches; after a successful wiki write, run `qmd update`.
 *
 *   node wiki.mjs <cursor|claude|codex|opencode> <event>
 *
 * JSON on stdin, JSON on stdout. A missing qmd, a bad payload, or an
 * unknown event exits 0 with `{}` so the agent is not blocked.
 */
import { execFile } from "node:child_process";
import { readFileSync, realpathSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { tmpdir } from "node:os";

const INDEX_CAP = 8_000;
const FILE_CAP = 12_000;
const TOTAL_CAP = 12_000;
// Cursor's carrier drops additional_context above 10_000 chars. Collection stays at the caps above.
const CURSOR_OUT_CAP = 10_000;
const TRUNC = "\n[truncated]";
const REVIEW = new Set(["review"]);
const WRITE_TOOLS = new Set(["write", "edit", "applypatch", "strreplace", "searchreplace"]);

const harness = process.argv[2];
const event = process.argv[3];

function capText(text, max) {
	if (text.length <= max) return text;
	if (max <= TRUNC.length) return TRUNC.slice(0, Math.max(0, max));
	return text.slice(0, max - TRUNC.length) + TRUNC;
}

function readText(abs) {
	try {
		return readFileSync(abs, "utf8");
	} catch {
		return null;
	}
}

function fileId(abs) {
	try {
		return realpathSync(abs);
	} catch {
		return resolve(abs);
	}
}

function dirId(cwd) {
	try {
		return realpathSync(cwd);
	} catch {
		return resolve(cwd);
	}
}

function isWikiRel(rel) {
	const p = rel.replaceAll("\\", "/").replace(/^\.\//, "");
	if (!p || p.split("/").includes("..")) return false;
	const base = p.slice(p.lastIndexOf("/") + 1);
	if (base === "CONTEXT.md" || base === "CLAUDE.md") return true;
	return /^docs\/.+\.md$/.test(p);
}

function execOut(cmd, args, cwd, timeout) {
	return new Promise((done) => {
		execFile(cmd, args, { cwd, timeout, encoding: "utf8", maxBuffer: 1024 * 1024 }, (err, stdout) => {
			done(err ? null : stdout);
		});
	});
}

async function gitRoot(cwd) {
	const out = await execOut("git", ["rev-parse", "--show-toplevel"], cwd, 5_000);
	const line = out?.trim();
	return line || null;
}

function nulSplit(text) {
	return text.split("\0").map((s) => s.trim()).filter(Boolean);
}

function unquote(path) {
	const t = path.trim();
	if (t.length >= 2 && ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))) {
		return t.slice(1, -1);
	}
	return t;
}

function pushPath(out, value) {
	if (typeof value !== "string") return;
	const t = unquote(value);
	if (t && !t.includes("://")) out.push(t);
}

function editTargets(input) {
	const out = [];
	if (!input || typeof input !== "object") return out;
	pushPath(out, input.path);
	pushPath(out, input._path);
	pushPath(out, input.file_path);
	pushPath(out, input.filePath);
	if (Array.isArray(input.paths)) for (const p of input.paths) pushPath(out, p);
	if (Array.isArray(input.edits)) {
		for (const entry of input.edits) {
			if (entry && typeof entry === "object") pushPath(out, entry.rename);
		}
	}
	const raw = typeof input.input === "string" ? input.input : typeof input._input === "string" ? input._input : typeof input.command === "string" ? input.command : "";
	if (!raw) return out;
	for (const line of raw.split("\n")) {
		if (line.startsWith("@@:open ")) pushPath(out, line.slice("@@:open ".length));
		else if (line.startsWith("[") && line.endsWith("]")) {
			const body = line.slice(1, -1);
			const tag = body.match(/#[0-9a-fA-F]{4}$/);
			pushPath(out, tag ? body.slice(0, -tag[0].length) : body);
		} else {
			const file = line.match(/^\*\*\* (?:Add|Update|Delete) File:\s*(.+)$/);
			if (file) pushPath(out, file[1]);
			const mv = line.match(/^\*\*\* Move to:\s*(.+)$/);
			if (mv) pushPath(out, mv[1]);
		}
	}
	return out;
}

function relFrom(root, cwd, p) {
	const abs = isAbsolute(p) ? p : resolve(cwd, p);
	for (const base of [root, cwd]) {
		const rel = relative(base, abs);
		if (!rel || rel.startsWith("..") || isAbsolute(rel)) continue;
		return rel.split(sep).join("/");
	}
	return null;
}

function safeJoin(root, rel) {
	if (isAbsolute(rel) || rel.split("/").includes("..")) return null;
	const abs = resolve(root, rel);
	const back = relative(root, abs);
	if (!back || back.startsWith("..") || isAbsolute(back)) return null;
	return abs;
}

function isReviewName(token) {
	const name = String(token).replace(/^[\w.-]+:/, "");
	return REVIEW.has(name);
}

function isReviewCommand(text) {
	if (typeof text !== "string") return false;
	const cmd = text.trim().match(/^\/(?:skill:)?(\S+)/)?.[1];
	return !!cmd && isReviewName(cmd);
}

function isReviewRead(tool, input) {
	const name = String(tool || "").toLowerCase();
	if (name !== "skill" && name !== "read") return false;
	const skill = input && (input.skill || input.name || input.skill_name);
	if (typeof skill === "string" && isReviewName(skill)) return true;
	const raw = [input?.path, input?.file_path, input?.filePath].filter((s) => typeof s === "string");
	for (const p of raw) {
		if (/^skill:\/\/review\/?$/.test(p)) return true;
		if (p.replaceAll("\\", "/").endsWith("/review/SKILL.md")) return true;
	}
	return false;
}

function isWrite(tool, ev) {
	if (ev === "afterFileEdit") return true;
	const name = String(tool || "").toLowerCase().replace(/[^a-z]/g, "");
	return WRITE_TOOLS.has(name);
}

async function changedWiki(root) {
	const diff = await execOut("git", ["diff", "--name-only", "-z", "HEAD"], root, 5_000);
	const extra = await execOut("git", ["ls-files", "--others", "--exclude-standard", "-z"], root, 5_000);
	if (diff == null && extra == null) return [];
	const seen = new Set();
	const out = [];
	for (const rel of [...(diff == null ? [] : nulSplit(diff)), ...(extra == null ? [] : nulSplit(extra))]) {
		const norm = rel.replaceAll("\\", "/");
		if (seen.has(norm) || !isWikiRel(norm)) continue;
		seen.add(norm);
		out.push(norm);
	}
	return out;
}

function statePath(session) {
	const dir = process.env.WIKI_HOOK_STATE || join(tmpdir(), "wiki-hook-state");
	mkdirSync(dir, { recursive: true });
	const safe = String(session).replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120);
	return join(dir, safe + ".json");
}

function loadState(session) {
	const empty = { dirs: [], injected: [] };
	const p = statePath(session);
	if (!existsSync(p)) return empty;
	try {
		const data = JSON.parse(readFileSync(p, "utf8"));
		return {
			dirs: Array.isArray(data.dirs) ? data.dirs : [],
			injected: Array.isArray(data.injected) ? data.injected : [],
		};
	} catch {
		return empty;
	}
}

function saveState(session, state) {
	writeFileSync(statePath(session), JSON.stringify(state));
}

function indexText(cwd, state) {
	const dir = dirId(cwd);
	if (state.dirs.includes(dir)) return null;
	state.dirs.push(dir);
	const abs = join(dir, "docs/INDEX.md");
	const text = readText(abs);
	if (text == null) return null;
	state.injected.push(fileId(abs));
	return capText(text, INDEX_CAP);
}

async function reviewText(cwd, state) {
	const root = await gitRoot(cwd);
	if (!root) return null;
	const files = await changedWiki(root);
	const injected = new Set(state.injected);
	const chunks = [];
	let used = 0;
	for (const rel of files) {
		const sepLen = chunks.length ? 2 : 0;
		const room = TOTAL_CAP - used - sepLen;
		const abs = safeJoin(root, rel);
		if (!abs || injected.has(fileId(abs))) continue;
		const text = readText(abs);
		if (text == null) continue;
		const header = `${rel}\n`;
		if (room <= header.length) continue;
		const body = capText(text, Math.min(FILE_CAP, room - header.length));
		chunks.push(header + body);
		used += sepLen + header.length + body.length;
		injected.add(fileId(abs));
		state.injected.push(fileId(abs));
	}
	return chunks.length ? chunks.join("\n\n") : null;
}

async function anyWiki(cwd, paths) {
	if (!paths.length) return false;
	const root = (await gitRoot(cwd)) ?? cwd;
	return paths.some((p) => {
		const rel = relFrom(root, cwd, p);
		return !!rel && isWikiRel(rel);
	});
}

function qmdUpdate(cwd) {
	return new Promise((done) => {
		execFile("qmd", ["update"], { cwd, timeout: 10_000, stdio: "ignore" }, () => done());
	});
}

function cwdOf(input) {
	if (typeof input.cwd === "string" && input.cwd) return input.cwd;
	if (Array.isArray(input.workspace_roots) && typeof input.workspace_roots[0] === "string") return input.workspace_roots[0];
	return process.cwd();
}

function sessionOf(input) {
	return input.session_id || input.conversation_id || input.sessionID || "default";
}

function toolInput(input) {
	const raw = input.tool_input ?? input.args;
	if (raw && typeof raw === "object") return raw;
	if (typeof raw === "string") {
		try {
			return JSON.parse(raw);
		} catch {
			return { command: raw };
		}
	}
	return {};
}

function joinNotes(a, b) {
	const parts = [a, b].filter(Boolean);
	return parts.length ? parts.join("\n\n") : null;
}

function emit(text) {
	if (harness === "cursor" && text && text.length > CURSOR_OUT_CAP) text = capText(text, CURSOR_OUT_CAP);
	if (harness === "opencode") return text ? { context: text } : {};
	if (!text) {
		if (harness === "cursor" && event === "beforeSubmitPrompt") return { continue: true };
		return {};
	}
	if (harness === "cursor") {
		if (event === "beforeSubmitPrompt") {
			return {
				continue: true,
				additional_context: text,
				hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: text },
			};
		}
		return { additional_context: text };
	}
	return { hookSpecificOutput: { hookEventName: event, additionalContext: text } };
}

async function readStdin() {
	const chunks = [];
	for await (const chunk of process.stdin) chunks.push(chunk);
	const raw = Buffer.concat(chunks).toString("utf8").trim();
	if (!raw) return {};
	return JSON.parse(raw);
}

async function main() {
	if (!["cursor", "claude", "codex", "opencode"].includes(harness) || !event) {
		process.stdout.write("{}\n");
		return;
	}
	const input = await readStdin();
	const cwd = cwdOf(input);
	const session = sessionOf(input);
	const state = loadState(session);
	if (input.source === "compact" || input.source === "clear" || input.source === "fork" || event === "compact") {
		state.dirs = [];
		state.injected = [];
	}
	const prompt = typeof input.prompt === "string" ? input.prompt : "";
	const tool = input.tool_name || "";
	const args = event === "afterFileEdit" ? input : toolInput(input);
	let text = null;

	const sessionEvents = new Set(["sessionStart", "SessionStart", "system", "compact"]);
	const promptEvents = new Set(["beforeSubmitPrompt", "UserPromptSubmit"]);
	const toolEvents = new Set(["postToolUse", "PostToolUse", "afterFileEdit", "tool"]);

	if (sessionEvents.has(event)) {
		const index = indexText(cwd, state);
		const pages = isReviewCommand(prompt) ? await reviewText(cwd, state) : null;
		text = joinNotes(index, pages);
	} else if (promptEvents.has(event)) {
		if (isReviewCommand(prompt)) text = await reviewText(cwd, state);
	} else if (toolEvents.has(event)) {
		const paths = event === "afterFileEdit" && typeof input.file_path === "string"
			? [input.file_path, ...editTargets(args)]
			: editTargets(args);
		const errored = input.is_error === true || input.isError === true;
		if (!errored && isWrite(tool, event) && (await anyWiki(cwd, paths))) {
			await qmdUpdate((await gitRoot(cwd)) ?? cwd);
		}
		if (event !== "afterFileEdit" && isReviewRead(tool, args)) text = await reviewText(cwd, state);
	}

	saveState(session, state);
	process.stdout.write(JSON.stringify(emit(text)) + "\n");
}

main().catch(() => {
	process.stdout.write("{}\n");
});
