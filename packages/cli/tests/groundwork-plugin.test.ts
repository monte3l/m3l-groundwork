// SPDX-FileCopyrightText: Copyright the m3l-groundwork contributors
// SPDX-License-Identifier: MIT

/** The groundwork Claude Code plugin's id and the commands that install it. */
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  CUSTOMIZE_COMMAND,
  MARKETPLACE_ADD_COMMAND,
  PLUGIN_ID,
  pluginInstallCommand,
} from "../src/groundwork-plugin.js";

describe("groundwork-plugin", () => {
  it("names the plugin and its customize command", () => {
    expect(PLUGIN_ID).toBe("groundwork@monte3l");
    expect(CUSTOMIZE_COMMAND).toBe("/groundwork:customize");
  });

  it("adds the monte3l marketplace from its GitHub repository", () => {
    expect(MARKETPLACE_ADD_COMMAND).toBe(
      "claude plugin marketplace add monte3l/m3l-plugins",
    );
  });

  it("installs the plugin with no scope by default", () => {
    expect(pluginInstallCommand()).toBe(
      "claude plugin install groundwork@monte3l",
    );
  });

  it("installs the plugin at project scope when asked", () => {
    expect(pluginInstallCommand("project")).toBe(
      "claude plugin install groundwork@monte3l --scope project",
    );
  });

  it("takes only the project scope", () => {
    expectTypeOf(pluginInstallCommand)
      .parameter(0)
      .toEqualTypeOf<"project" | undefined>();
    expectTypeOf(pluginInstallCommand).returns.toBeString();
  });
});
