/**
 * Wiki hook for OpenCode. Same behavior as omp/extensions/wiki-hooks.ts.
 * The script under hooks/wiki.mjs owns the caps, the once-per-directory
 * index, the review-page diff, and `qmd update`.
 */
import type { Plugin } from "@opencode-ai/plugin";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const script = join(dirname(fileURLToPath(import.meta.url)), "../../hooks/wiki.mjs");

function context(event: string, payload: unknown): string {
  try {
    const out = execFileSync(process.execPath, [script, "opencode", event], {
      input: JSON.stringify(payload),
      encoding: "utf8",
      timeout: 15_000,
    });
    const parsed = JSON.parse(out) as { context?: unknown };
    return typeof parsed.context === "string" ? parsed.context : "";
  } catch {
    return "";
  }
}

function textOf(parts: { text?: string }[]): string {
  return parts.map((p) => (typeof p.text === "string" ? p.text : "")).filter(Boolean).join("\n");
}

export const WikiHooks: Plugin = async (plugin) => {
  const prompts = new Map<string, string>();
  return {
    "chat.message": async (input, output) => {
      const text = textOf(output.parts);
      if (text) prompts.set(input.sessionID, text);
    },
    "command.execute.before": async (input) => {
      if (input.command === "review") prompts.set(input.sessionID, `/review ${input.arguments}`.trim());
    },
    "experimental.chat.system.transform": async (input, output) => {
      const sid = input.sessionID || "opencode";
      const prompt = prompts.get(sid) || "";
      const note = context("system", {
        sessionID: sid,
        cwd: plugin.directory,
        prompt,
      });
      if (prompt) prompts.delete(sid);
      if (note) output.system.push(note);
    },
    "tool.execute.after": async (input, output) => {
      const note = context("tool", {
        sessionID: input.sessionID,
        cwd: plugin.directory,
        tool_name: input.tool,
        tool_input: input.args,
      });
      if (note) output.output = output.output ? `${output.output}\n${note}` : note;
    },
    "experimental.session.compacting": async (input, output) => {
      const note = context("compact", { sessionID: input.sessionID, cwd: plugin.directory });
      if (note) output.context.push(note);
    },
  };
};

export default WikiHooks;
