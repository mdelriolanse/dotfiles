/**
 * Wiki hooks. No model calls.
 * before_agent_start: once per cwd, inject docs/INDEX.md when it exists.
 * before_agent_start and a review skill read: append wiki pages the diff touches.
 * tool_result: after a successful write/edit of a wiki file, run `qmd update`.
 */
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { execFile } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

const INDEX_CAP = 8_000;
const FILE_CAP = 12_000;
const TOTAL_CAP = 12_000;
const TRUNC = "\n[truncated]";
const REVIEW = new Set(["code-review", "review", "deep-review"]);
const WRITE_TOOLS = new Set(["write", "edit", "apply_patch"]);

function isReviewName(token: string): boolean {
	const name = token.replace(/^[\w.-]+:/, "");
	return REVIEW.has(name);
}

function isReviewCommand(text: string): boolean {
	const cmd = text.trim().match(/^\/(?:skill:)?(\S+)/)?.[1];
	return !!cmd && isReviewName(cmd);
}

function isWikiRel(rel: string): boolean {
	const p = rel.replaceAll("\\", "/").replace(/^\.\//, "");
	if (!p || p.split("/").includes("..")) return false;
	const base = p.slice(p.lastIndexOf("/") + 1);
	if (base === "CONTEXT.md" || base === "CLAUDE.md") return true;
	return /^docs\/.+\.md$/.test(p);
}

function capText(text: string, max: number): string {
	if (text.length <= max) return text;
	if (max <= TRUNC.length) return TRUNC.slice(0, Math.max(0, max));
	return text.slice(0, max - TRUNC.length) + TRUNC;
}

function readText(abs: string): string | null {
	try {
		return readFileSync(abs, "utf8");
	} catch {
		return null;
	}
}

function fileId(abs: string): string {
	try {
		return realpathSync(abs);
	} catch {
		return resolve(abs);
	}
}

function dirId(cwd: string): string {
	try {
		return realpathSync(cwd);
	} catch {
		return resolve(cwd);
	}
}

function execOut(cmd: string, args: string[], cwd: string, timeout: number): Promise<string | null> {
	return new Promise((resolveOut) => {
		execFile(cmd, args, { cwd, timeout, encoding: "utf8", maxBuffer: 1024 * 1024 }, (err, stdout) => {
			if (err) resolveOut(null);
			else resolveOut(stdout);
		});
	});
}

function execIgnore(cmd: string, args: string[], cwd: string, timeout: number): Promise<void> {
	return new Promise((resolveOut) => {
		execFile(cmd, args, { cwd, timeout, stdio: ["ignore", "ignore", "ignore"] }, () => resolveOut());
	});
}

async function gitRoot(cwd: string): Promise<string | null> {
	const out = await execOut("git", ["rev-parse", "--show-toplevel"], cwd, 5_000);
	const line = out?.trim();
	return line || null;
}

function nulSplit(text: string): string[] {
	return text.split("\0").map((s) => s.trim()).filter(Boolean);
}

function inputRecord(input: unknown): Record<string, unknown> {
	return input && typeof input === "object" ? (input as Record<string, unknown>) : {};
}

function unquote(path: string): string {
	const t = path.trim();
	if (t.length >= 2 && ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))) {
		return t.slice(1, -1);
	}
	return t;
}

function pushPath(out: string[], value: unknown) {
	if (typeof value !== "string") return;
	const t = unquote(value);
	if (t && !t.includes("://")) out.push(t);
}

/** Paths a write/edit/apply_patch call targets. Edit's default mode names files inside `input`. */
function editTargets(input: Record<string, unknown>): string[] {
	const out: string[] = [];
	pushPath(out, input.path);
	pushPath(out, input._path);
	if (Array.isArray(input.paths)) for (const p of input.paths) pushPath(out, p);
	if (Array.isArray(input.edits)) {
		for (const entry of input.edits) {
			if (entry && typeof entry === "object") pushPath(out, (entry as { rename?: unknown }).rename);
		}
	}
	const raw = typeof input.input === "string" ? input.input : typeof input._input === "string" ? input._input : "";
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

function relFrom(root: string, cwd: string, p: string): string | null {
	const abs = isAbsolute(p) ? p : resolve(cwd, p);
	for (const base of [root, cwd]) {
		const rel = relative(base, abs);
		if (!rel || rel.startsWith("..") || isAbsolute(rel)) continue;
		return rel.split(sep).join("/");
	}
	return null;
}

async function anyWiki(cwd: string, paths: string[]): Promise<boolean> {
	if (!paths.length) return false;
	const root = (await gitRoot(cwd)) ?? cwd;
	return paths.some((p) => {
		const rel = relFrom(root, cwd, p);
		return !!rel && isWikiRel(rel);
	});
}

function firstTouch(cwd: string, seen: Set<string>, injected: Set<string>): string | null {
	const dir = dirId(cwd);
	if (seen.has(dir)) return null;
	seen.add(dir);
	const abs = join(dir, "docs/INDEX.md");
	const text = readText(abs);
	if (text == null) return null;
	injected.add(fileId(abs));
	return capText(text, INDEX_CAP);
}

async function changedWiki(root: string): Promise<string[]> {
	const diff = await execOut("git", ["diff", "--name-only", "-z", "HEAD"], root, 5_000);
	const extra = await execOut("git", ["ls-files", "--others", "--exclude-standard", "-z"], root, 5_000);
	if (diff == null && extra == null) return [];
	const seen = new Set<string>();
	const out: string[] = [];
	for (const rel of [...(diff == null ? [] : nulSplit(diff)), ...(extra == null ? [] : nulSplit(extra))]) {
		const norm = rel.replaceAll("\\", "/");
		if (seen.has(norm) || !isWikiRel(norm)) continue;
		seen.add(norm);
		out.push(norm);
	}
	return out;
}

function safeJoin(root: string, rel: string): string | null {
	if (isAbsolute(rel) || rel.split("/").includes("..")) return null;
	const abs = resolve(root, rel);
	const back = relative(root, abs);
	if (!back || back.startsWith("..") || isAbsolute(back)) return null;
	return abs;
}

async function reviewPages(cwd: string, injected: Set<string>): Promise<string | null> {
	const root = await gitRoot(cwd);
	if (!root) return null;
	const files = await changedWiki(root);
	const chunks: string[] = [];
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
	}
	return chunks.length ? chunks.join("\n\n") : null;
}

async function qmdUpdate(cwd: string): Promise<void> {
	const root = (await gitRoot(cwd)) ?? cwd;
	await execIgnore("qmd", ["update"], root, 10_000);
}

function hidden(notes: string[]) {
	return {
		message: {
			customType: "wiki-context",
			content: notes.map((t) => ({ type: "text" as const, text: t })),
			display: "hidden",
		},
	};
}

export default function wikiHooks(pi: ExtensionAPI) {
	let typed: string | undefined;
	const seenCwd = new Set<string>();
	const injected = new Set<string>();

	pi.on("input", async (event) => {
		typed = event.text;
	});

	pi.on("before_agent_start", async (event, ctx) => {
		if ("reason" in event && event.reason === "revive") return;
		const raw = typed ?? event.prompt;
		typed = undefined;
		const notes: string[] = [];
		const index = firstTouch(ctx.cwd, seenCwd, injected);
		if (index) notes.push(index);
		if (isReviewCommand(raw)) {
			const pages = await reviewPages(ctx.cwd, injected);
			if (pages) notes.push(pages);
		}
		if (!notes.length) return;
		return hidden(notes);
	});

	pi.on("tool_result", async (event, ctx) => {
		const input = inputRecord(event.input);
		if (!event.isError && WRITE_TOOLS.has(event.toolName)) {
			if (await anyWiki(ctx.cwd, editTargets(input))) await qmdUpdate(ctx.cwd);
		}
		if (event.isError || event.toolName !== "read") return;
		const skill = typeof input.path === "string" ? input.path.match(/^skill:\/\/([^/\s?#]+)\/?$/)?.[1] : undefined;
		if (!skill || !isReviewName(skill)) return;
		const pages = await reviewPages(ctx.cwd, injected);
		if (!pages) return;
		return { content: [...event.content, { type: "text" as const, text: pages }] };
	});
}
