// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/**
 * The groundwork Claude Code plugin: its id, the command that runs its
 * `/customize` skill, and the commands that install it. Since 2.0.0 the
 * plugin, not the CLI, ships the guard hooks and the customize skill.
 */

/**
 * The plugin's id in the monte3l marketplace, as `enabledPlugins` names it.
 *
 * @example
 * ```ts
 * import { PLUGIN_ID } from "./groundwork-plugin.js";
 *
 * console.log(PLUGIN_ID); // "groundwork@monte3l"
 * ```
 */
export const PLUGIN_ID = "groundwork@monte3l";

/**
 * The slash command that runs the plugin's customize skill.
 *
 * @example
 * ```ts
 * import { CUSTOMIZE_COMMAND } from "./groundwork-plugin.js";
 *
 * console.log(`run ${CUSTOMIZE_COMMAND} update`);
 * ```
 */
export const CUSTOMIZE_COMMAND = "/groundwork:customize";

/**
 * The command that adds the monte3l marketplace from its GitHub repository.
 *
 * @example
 * ```ts
 * import { MARKETPLACE_ADD_COMMAND } from "./groundwork-plugin.js";
 *
 * console.log(`  ${MARKETPLACE_ADD_COMMAND}`);
 * ```
 */
export const MARKETPLACE_ADD_COMMAND =
  "claude plugin marketplace add monte3l/m3l-plugins";

/**
 * The command that installs the plugin, at project scope when `scope` is
 * `"project"` and at Claude Code's default scope otherwise.
 *
 * @example
 * ```ts
 * import { pluginInstallCommand } from "./groundwork-plugin.js";
 *
 * pluginInstallCommand(); // "claude plugin install groundwork@monte3l"
 * pluginInstallCommand("project"); // "... groundwork@monte3l --scope project"
 * ```
 */
export function pluginInstallCommand(scope?: "project"): string {
  const base = `claude plugin install ${PLUGIN_ID}`;
  return scope === undefined ? base : `${base} --scope ${scope}`;
}
