import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { CodeBuddyAccountStore } from "../src/accounts.js";

const tempRoots: string[] = [];

function makeTempRoot(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "codexhost-codebuddy-accounts-"));
  tempRoots.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempRoots.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("CodeBuddyAccountStore", () => {
  it("lists the local account, adds isolated API key accounts without exposing secrets, and cleans up on remove", async () => {
    const root = makeTempRoot();
    const adopted = path.join(root, ".codebuddy");
    mkdirSync(adopted, { recursive: true });
    writeFileSync(path.join(adopted, "user-state.json"), "{}", "utf8");
    const authInfo = path.join(root, "Tencent-Cloud.coding-copilot.info");
    writeFileSync(
      authInfo,
      JSON.stringify({
        account: { nickname: "alice", phoneNumber: "138****0000" },
        auth: { accessToken: "tok", domain: "www.codebuddy.cn" },
      }),
      "utf8",
    );

    const store = new CodeBuddyAccountStore(path.join(root, "data"), adopted, authInfo);
    expect(await store.list()).toEqual([
      {
        id: "adopted",
        label: "alice",
        detail: "138****0000 · www.codebuddy.cn",
        signedIn: true,
        current: true,
        removable: false,
      },
    ]);
    expect(store.environment()).toEqual({});

    await store.addApiKey({ label: "Team Key", apiKey: "cb_secret_1234567890" });
    const afterAdd = await store.list();
    expect(afterAdd).toHaveLength(2);
    const added = afterAdd.find((entry) => entry.id !== "adopted")!;
    expect(added.label).toBe("Team Key");
    expect(added.detail).not.toContain("secret_123456");
    expect(added.current).toBe(true);
    expect(added.removable).toBe(true);

    const activeEnv = store.environment();
    expect(activeEnv.CODEBUDDY_API_KEY).toBe("cb_secret_1234567890");
    expect(activeEnv.CODEBUDDY_CONFIG_DIR).toBeTruthy();
    expect(existsSync(activeEnv.CODEBUDDY_CONFIG_DIR!)).toBe(true);

    await store.select("adopted");
    expect(store.environment()).toEqual({});
    await expect(store.remove("adopted")).rejects.toThrow();

    await store.remove(added.id);
    expect(existsSync(activeEnv.CODEBUDDY_CONFIG_DIR!)).toBe(false);
    expect(await store.list()).toHaveLength(1);
  });

  it("supports isolated OAuth login accounts via CODEBUDDY_AUTH_FILE_PATH and CODEBUDDY_CONFIG_DIR", async () => {
    const root = makeTempRoot();
    const adopted = path.join(root, ".codebuddy");
    mkdirSync(adopted, { recursive: true });
    const nativeAuthInfo = path.join(root, "Tencent-Cloud.coding-copilot.info");
    writeFileSync(
      nativeAuthInfo,
      JSON.stringify({
        account: { nickname: "main-user", phoneNumber: "138****0000" },
        auth: { accessToken: "tok-main", domain: "www.codebuddy.cn" },
      }),
      "utf8",
    );

    const store = new CodeBuddyAccountStore(path.join(root, "data"), adopted, nativeAuthInfo);
    expect(store.addMode).toBe("login");

    const launchedEnvs: NodeJS.ProcessEnv[] = [];
    const fakeLaunch = ((
      _cmd: string,
      _args: readonly string[],
      options?: { env?: NodeJS.ProcessEnv },
    ) => {
      if (options?.env) launchedEnvs.push(options.env);
      return { on() {}, unref() {} };
    }) as never;

    await store.beginLogin("codebuddy", { CODEBUDDY_API_KEY: "should-not-leak" }, fakeLaunch);
    await store.beginLogin("codebuddy", {}, fakeLaunch);

    // Reuses unsigned pending login slot instead of creating duplicates.
    const pendingList = await store.list();
    expect(pendingList).toHaveLength(2);
    expect(launchedEnvs).toHaveLength(2);
    expect(launchedEnvs[0]?.CODEBUDDY_API_KEY).toBeUndefined();
    expect(launchedEnvs[0]?.CODEBUDDY_AUTH_FILE_PATH).toBe(
      launchedEnvs[1]?.CODEBUDDY_AUTH_FILE_PATH,
    );

    const pending = pendingList.find((entry) => entry.id !== "adopted")!;
    expect(pending.signedIn).toBe(false);
    expect(pending.current).toBe(false);
    await expect(store.select(pending.id)).rejects.toThrow(/not signed in/i);

    const authFile = launchedEnvs[0]!.CODEBUDDY_AUTH_FILE_PATH!;
    writeFileSync(
      authFile,
      JSON.stringify({
        account: { nickname: "second-user", phoneNumber: "139****1111" },
        auth: { accessToken: "tok-second", domain: "www.codebuddy.cn" },
      }),
      "utf8",
    );

    await store.select(pending.id);
    const activeList = await store.list();
    expect(activeList.find((entry) => entry.id === pending.id)).toEqual({
      id: pending.id,
      label: "second-user",
      detail: "139****1111 · www.codebuddy.cn",
      signedIn: true,
      current: true,
      removable: true,
    });
    expect(store.environment()).toEqual({
      CODEBUDDY_CONFIG_DIR: launchedEnvs[0]!.CODEBUDDY_CONFIG_DIR,
      CODEBUDDY_AUTH_FILE_PATH: authFile,
    });

    await store.remove(pending.id);
    expect(existsSync(authFile)).toBe(false);
    expect(existsSync(nativeAuthInfo)).toBe(true);
    expect(store.environment()).toEqual({});
  });
});
