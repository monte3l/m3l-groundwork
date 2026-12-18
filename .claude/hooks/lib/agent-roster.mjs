// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * The writer-spoke roster: the only subagent names a PreToolUse[Write|Edit|Bash]
 * hook trusts to write into a guarded `src/`/`tests/` path. Kept as one
 * small, static source so `guard-hub-src-writes.mjs` and this project's
 * `code-implementer`/`test-author` agent definitions can't silently drift
 * apart on who's authorized to write what.
 */
export const WRITER_SPOKES = new Set(["test-author", "code-implementer"]);

/**
 * The roster name an agent type stands for: the name itself, or the part after
 * the last `:` when the agent comes from a plugin (Claude Code names a plugin's
 * agent `<plugin>:<agent>`). Undefined when there is no usable name.
 *
 * @param {unknown} agentType
 * @returns {string | undefined}
 */
export function rosterName(agentType) {
  if (typeof agentType !== "string") return undefined;
  const name = agentType.slice(agentType.lastIndexOf(":") + 1);
  return name.length > 0 ? name : undefined;
}

/**
 * True when `agentType` is a writer spoke, as an exact roster name or as a
 * plugin-scoped one (`my-plugin:code-implementer`). The plugin prefix is not
 * checked: any plugin's agent with a writer's name counts, the same trust the
 * exact name already gets from a project's own `.claude/agents/`.
 *
 * @param {unknown} agentType
 * @returns {boolean}
 */
export function isWriterSpoke(agentType) {
  const name = rosterName(agentType);
  return name !== undefined && WRITER_SPOKES.has(name);
}
