import { expect, it } from "vitest";

import {
  CLIENT_CHANNEL_METHODS,
  CONSOLE_HOST_METHODS,
  HOST_SCHEDULE_METHODS,
  MODEL_SOURCE_METHODS,
} from "../src/index.js";

it("lets Web and the console call every model source method", () => {
  for (const method of MODEL_SOURCE_METHODS) {
    expect(CLIENT_CHANNEL_METHODS).toContain(method);
    expect(CONSOLE_HOST_METHODS).toContain(method);
  }
});

it("lets Web and the console call every automatic task method", () => {
  for (const method of HOST_SCHEDULE_METHODS) {
    expect(CLIENT_CHANNEL_METHODS).toContain(method);
    expect(CONSOLE_HOST_METHODS).toContain(method);
  }
});
