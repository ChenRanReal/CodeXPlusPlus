import { encodeHarnessPluginRoute, harnessIdSchema } from "@codexplus/shared-contracts";
import type { JsonObject } from "@codexplus/protocol-core";
import { describe, expect, it } from "vitest";

import {
  createFixture,
  readJsonLine,
  requestId,
  requiredMessageId,
  startExternalThread,
  stopFixture,
  writeRequest,
} from "./app-server-host-fixture.js";

describe("Host Model provider", () => {
  it("answers model/list for the Host's own provider instead of native Codex", async () => {
    const fixture = createFixture();
    const transportModelId = encodeHarnessPluginRoute({ harnessId: harnessIdSchema.parse("pi") });
    await startExternalThread(fixture, transportModelId);

    writeRequest(fixture.desktopInput, {
      id: 50,
      method: "model/list",
      params: { modelProvider: "codexplus", includeHidden: true, cursor: null, limit: 100 },
    });
    const response = await fixture.collector.waitFor((message) => requestId(message, 50));

    expect(response.error).toBeUndefined();
    expect(response.result).toMatchObject({ nextCursor: null });
    const data = (response.result as JsonObject).data as JsonObject[];
    expect(data).toEqual([
      expect.objectContaining({
        id: transportModelId,
        model: transportModelId,
        displayName: "pi",
        isDefault: true,
      }),
    ]);
    // Native Codex has no such provider; the request must never reach it.
    expect(fixture.official.stdin.read()).toBeNull();
    await stopFixture(fixture);
  });

  it("still forwards model/list for other providers to native Codex", async () => {
    const fixture = createFixture();
    await fixture.ready;
    const request = {
      id: 51,
      method: "model/list",
      params: { modelProvider: "openai", includeHidden: true, cursor: null, limit: 100 },
    };
    writeRequest(fixture.desktopInput, request);

    const forwarded = await readJsonLine(fixture.official.stdin);
    expect({ ...forwarded, id: 51 }).toEqual(request);
    writeRequest(fixture.official.stdout, {
      id: requiredMessageId(forwarded),
      result: { data: [] },
    });
    await expect(fixture.collector.waitFor((message) => requestId(message, 51))).resolves.toEqual({
      id: 51,
      result: { data: [] },
    });
    await stopFixture(fixture);
  });
});
