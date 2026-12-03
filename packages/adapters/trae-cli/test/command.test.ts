import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  TRAE_PERSONAL_LOGIN_ARGUMENTS,
  traeAcpArguments,
  traeCliCompatible,
  traePersonalLoginCommand,
} from "../src/command.js";

describe("TRAE CLI command", () => {
  it("signs in with the personal account switch", () => {
    expect(TRAE_PERSONAL_LOGIN_ARGUMENTS).toEqual([
      "--enable",
      "personal_user_login",
      "login",
      "--personal",
    ]);
    expect(traePersonalLoginCommand()).toBe(
      "traecli --enable personal_user_login login --personal",
    );
  });

  it("accepts CLI 2.0 from 0.217.0", () => {
    expect(traeCliCompatible("0.216.9")).toBe(false);
    expect(traeCliCompatible("0.217.0")).toBe(true);
    expect(traeCliCompatible("0.218.0")).toBe(true);
    expect(traeCliCompatible("1.0.0")).toBe(true);
  });

  it("trusts the session directory only on the ACP command line", () => {
    const cwd = mkdtempSync(path.join(tmpdir(), "trae-trust-"));
    const args = traeAcpArguments(cwd);
    expect(args.at(-2)).toBe("acp");
    expect(args.at(-1)).toBe("serve");
    expect(args[0]).toBe("-c");
    expect(args[1]).toContain('trust_level="trusted"');
    expect(args[1]).toContain(JSON.stringify(cwd));
  });
});
