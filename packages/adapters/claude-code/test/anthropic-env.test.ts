import { expect, it } from "vitest";

import { claudeLaunchEnv } from "../src/anthropic-env.js";

it("drops a blank Anthropic endpoint so the launch uses the official API", () => {
  expect(
    claudeLaunchEnv({
      ANTHROPIC_BASE_URL: "",
      ANTHROPIC_API_KEY: "",
      ANTHROPIC_AUTH_TOKEN: "",
      PATH: "C:\\bin",
    }),
  ).toEqual({ PATH: "C:\\bin" });
  expect(claudeLaunchEnv({ ANTHROPIC_BASE_URL: "http://127.0.0.1:8792" })).toEqual({
    ANTHROPIC_BASE_URL: "http://127.0.0.1:8792",
  });
});
