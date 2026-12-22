import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  ANTIGRAVITY_NATIVE_CREDENTIAL_TARGET,
  AntigravityAccountStore,
  type AntigravityKeyring,
} from "../src/accounts.js";

const tempRoots: string[] = [];

function makeTempRoot(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "codexplus-agy-accounts-"));
  tempRoots.push(dir);
  return dir;
}

function createMemoryKeyring(initial?: Record<string, string>): {
  keyring: AntigravityKeyring;
  entries: Map<string, string>;
} {
  const entries = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    entries,
    keyring: {
      async read(target) {
        return entries.get(target) ?? null;
      },
      async write(target, secret) {
        entries.set(target, secret);
      },
      async delete(target) {
        entries.delete(target);
      },
    },
  };
}

function payloadFor(email: string, token = `tok-${email}`): string {
  return JSON.stringify({ id_token_email: email, token, auth_method: "oauth" });
}

afterEach(() => {
  for (const dir of tempRoots.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("AntigravityAccountStore", () => {
  it("adopts the native keyring account, backs it up before adding a second account, switches cleanly, and restores on cancelled pending login", async () => {
    const root = makeTempRoot();
    const { keyring, entries } = createMemoryKeyring({
      [ANTIGRAVITY_NATIVE_CREDENTIAL_TARGET]: payloadFor("first@gmail.com"),
    });
    const store = new AntigravityAccountStore(root, keyring, "win32");

    const initial = await store.list();
    expect(initial).toHaveLength(1);
    expect(initial[0]).toMatchObject({
      label: "first@gmail.com",
      signedIn: true,
      current: true,
      removable: false,
    });
    const firstId = initial[0]!.id;

    // Begin login backs up first account, clears native slot, and marks pending.
    let launched = false;
    await store.beginLogin("agy.exe", {}, (() => {
      launched = true;
      return { unref() {} };
    }) as never);
    expect(launched).toBe(true);
    expect(entries.has(ANTIGRAVITY_NATIVE_CREDENTIAL_TARGET)).toBe(false);
    expect((await store.list()).map((item) => [item.label, item.signedIn])).toEqual([
      ["first@gmail.com", true],
      ["Antigravity 账号（待登录）", false],
    ]);

    // Cancelling pending login automatically restores the original native credential.
    await store.remove("pending");
    expect(entries.get(ANTIGRAVITY_NATIVE_CREDENTIAL_TARGET)).toBe(payloadFor("first@gmail.com"));
    expect(await store.list()).toHaveLength(1);

    // Completing login with a second Google account adds it and switches active to it.
    await store.beginLogin("agy.exe", {}, (() => ({ unref() {} })) as never);
    entries.set(ANTIGRAVITY_NATIVE_CREDENTIAL_TARGET, payloadFor("second@gmail.com"));
    const afterSecond = await store.list();
    expect(afterSecond).toHaveLength(2);
    const second = afterSecond.find((item) => item.label === "second@gmail.com")!;
    expect(second.current).toBe(true);
    expect(second.removable).toBe(true);

    // Switching back to the first account swaps the native keyring slot.
    await store.select(firstId);
    expect(entries.get(ANTIGRAVITY_NATIVE_CREDENTIAL_TARGET)).toBe(payloadFor("first@gmail.com"));
    expect(await store.activeEmail()).toBe("first@gmail.com");

    // Removing the current account falls back to the remaining saved account.
    await store.remove(firstId);
    expect(entries.get(ANTIGRAVITY_NATIVE_CREDENTIAL_TARGET)).toBe(payloadFor("second@gmail.com"));
    expect(await store.list()).toHaveLength(1);
  });

  it("inspects every saved account in order, persists refreshed tokens, restores native credentials, and skips during pending login", async () => {
    const root = makeTempRoot();
    const { keyring, entries } = createMemoryKeyring({
      [ANTIGRAVITY_NATIVE_CREDENTIAL_TARGET]: payloadFor("first@gmail.com", "tok-1"),
    });
    const store = new AntigravityAccountStore(root, keyring, "win32");
    const first = (await store.list())[0]!;

    await store.beginLogin("agy.exe", {}, (() => ({ unref() {} })) as never);
    // While pendingLogin is active, inspectAllAccounts must not touch the keyring.
    expect(await store.inspectAllAccounts(async () => "should-not-run")).toEqual([]);
    expect(entries.has(ANTIGRAVITY_NATIVE_CREDENTIAL_TARGET)).toBe(false);

    // Complete second account login, then switch back to first so first is current.
    entries.set(ANTIGRAVITY_NATIVE_CREDENTIAL_TARGET, payloadFor("second@gmail.com", "tok-2"));
    const listed = await store.list();
    const second = listed.find((item) => item.label === "second@gmail.com")!;
    await store.select(first.id);

    const observedTokens: Array<{
      email: string;
      current: boolean;
      activeToken: string | undefined;
    }> = [];
    const inspected = await store.inspectAllAccounts(async (account) => {
      const raw = entries.get(ANTIGRAVITY_NATIVE_CREDENTIAL_TARGET);
      const parsed = raw ? (JSON.parse(raw) as { token?: string }) : undefined;
      observedTokens.push({
        email: account.email,
        current: account.current,
        activeToken: parsed?.token,
      });
      // Simulate `agy` refreshing the second account's token while inspecting it.
      if (account.email === "second@gmail.com") {
        entries.set(
          ANTIGRAVITY_NATIVE_CREDENTIAL_TARGET,
          payloadFor("second@gmail.com", "tok-2-refreshed"),
        );
      }
      return `quota:${account.email}`;
    });

    expect(observedTokens).toEqual([
      { email: "first@gmail.com", current: true, activeToken: "tok-1" },
      { email: "second@gmail.com", current: false, activeToken: "tok-2" },
    ]);
    expect(inspected).toEqual([
      { id: first.id, email: "first@gmail.com", current: true, result: "quota:first@gmail.com" },
      {
        id: second.id,
        email: "second@gmail.com",
        current: false,
        result: "quota:second@gmail.com",
      },
    ]);
    // Original current account credential is always restored to the native keyring slot.
    expect(entries.get(ANTIGRAVITY_NATIVE_CREDENTIAL_TARGET)).toBe(
      payloadFor("first@gmail.com", "tok-1"),
    );
    // Refreshed token for the second account was persisted to its vault slot.
    expect(entries.get(`codexplus:antigravity:${second.id}`)).toBe(
      payloadFor("second@gmail.com", "tok-2-refreshed"),
    );
  });

  it("preempts an in-flight non-current keyring swap for runWithActiveAccount and preserves refreshed current tokens", async () => {
    const root = makeTempRoot();
    const writes: string[] = [];
    const { keyring: baseKeyring, entries } = createMemoryKeyring({
      [ANTIGRAVITY_NATIVE_CREDENTIAL_TARGET]: payloadFor("pro@gmail.com", "tok-pro-stale"),
    });
    const keyring: AntigravityKeyring = {
      read: (target) => baseKeyring.read(target),
      async write(target, secret) {
        if (target === ANTIGRAVITY_NATIVE_CREDENTIAL_TARGET) writes.push(secret);
        await baseKeyring.write(target, secret);
      },
      delete: (target) => baseKeyring.delete(target),
    };
    const store = new AntigravityAccountStore(root, keyring, "win32");
    const pro = (await store.list())[0]!;

    await store.beginLogin("agy.exe", {}, (() => ({ unref() {} })) as never);
    entries.set(ANTIGRAVITY_NATIVE_CREDENTIAL_TARGET, payloadFor("free@gmail.com", "tok-free"));
    await store.list();
    await store.beginLogin("agy.exe", {}, (() => ({ unref() {} })) as never);
    entries.set(ANTIGRAVITY_NATIVE_CREDENTIAL_TARGET, payloadFor("third@gmail.com", "tok-third"));
    const all = await store.list();
    const free = all.find((item) => item.label === "free@gmail.com")!;
    const third = all.find((item) => item.label === "third@gmail.com")!;
    await store.select(pro.id);
    writes.length = 0;

    let enteredFreeProbe!: () => void;
    const freeProbeStarted = new Promise<void>((resolve) => {
      enteredFreeProbe = resolve;
    });
    let freeProbeAborted = false;
    const inspectedThird = { called: false };

    const inspectPromise = store.inspectAllAccounts(
      async (account, signal) => {
        if (account.current) {
          // Simulate `agy` refreshing the current account's expired token during its own probe.
          entries.set(
            ANTIGRAVITY_NATIVE_CREDENTIAL_TARGET,
            payloadFor("pro@gmail.com", "tok-pro-refreshed"),
          );
          return "quota:pro";
        }
        if (account.id === third.id) {
          inspectedThird.called = true;
          return "quota:third";
        }
        enteredFreeProbe();
        await new Promise<void>((resolve) => {
          if (signal?.aborted) {
            freeProbeAborted = true;
            resolve();
            return;
          }
          signal?.addEventListener(
            "abort",
            () => {
              freeProbeAborted = true;
              resolve();
            },
            { once: true },
          );
        });
        return null;
      },
      undefined,
      {
        resolveCachedNonCurrent: (account, { skipped }) =>
          skipped ? `cached:${account.email}` : null,
      },
    );

    await freeProbeStarted;
    expect(entries.get(ANTIGRAVITY_NATIVE_CREDENTIAL_TARGET)).toBe(
      payloadFor("free@gmail.com", "tok-free"),
    );

    let observedBySession: string | undefined;
    await store.runWithActiveAccount(async () => {
      observedBySession = entries.get(ANTIGRAVITY_NATIVE_CREDENTIAL_TARGET);
    });

    const results = await inspectPromise;
    expect(freeProbeAborted).toBe(true);
    expect(inspectedThird.called).toBe(false);
    // Foreground session saw the restored AND refreshed active account, never the non-current account.
    expect(observedBySession).toBe(payloadFor("pro@gmail.com", "tok-pro-refreshed"));
    expect(entries.get(ANTIGRAVITY_NATIVE_CREDENTIAL_TARGET)).toBe(
      payloadFor("pro@gmail.com", "tok-pro-refreshed"),
    );
    expect(entries.get(`codexplus:antigravity:${pro.id}`)).toBe(
      payloadFor("pro@gmail.com", "tok-pro-refreshed"),
    );
    expect(results).toEqual([
      { id: pro.id, email: "pro@gmail.com", current: true, result: "quota:pro" },
      { id: free.id, email: "free@gmail.com", current: false, result: "cached:free@gmail.com" },
      { id: third.id, email: "third@gmail.com", current: false, result: "cached:third@gmail.com" },
    ]);

    // When non-current accounts hit fresh cache, inspectAllAccounts must not touch the native keyring.
    writes.length = 0;
    const cachedRun = await store.inspectAllAccounts(
      async (account) => {
        expect(account.current).toBe(true);
        return "quota:pro-2";
      },
      undefined,
      {
        resolveCachedNonCurrent: (account, { skipped }) =>
          skipped ? null : `fresh:${account.email}`,
      },
    );
    expect(writes).toEqual([]);
    expect(cachedRun.map((entry) => entry.result)).toEqual([
      "quota:pro-2",
      "fresh:free@gmail.com",
      "fresh:third@gmail.com",
    ]);
  });

  it("reads and writes a saved credential without changing the live keyring slot", async () => {
    const root = makeTempRoot();
    const { keyring, entries } = createMemoryKeyring({
      [ANTIGRAVITY_NATIVE_CREDENTIAL_TARGET]: payloadFor("first@gmail.com", "tok-1"),
    });
    const store = new AntigravityAccountStore(root, keyring, "win32");
    const first = (await store.list())[0]!;
    await store.beginLogin("agy.exe", {}, (() => ({ unref() {} })) as never);
    entries.set(ANTIGRAVITY_NATIVE_CREDENTIAL_TARGET, payloadFor("second@gmail.com", "tok-2"));
    await store.list();
    await store.select(first.id);

    const second = (await store.list()).find((item) => item.label === "second@gmail.com")!;
    expect(await store.readSavedCredential(second.id)).toBe(
      payloadFor("second@gmail.com", "tok-2"),
    );
    await store.writeSavedCredential(second.id, payloadFor("second@gmail.com", "tok-2-refreshed"));
    expect(await store.readSavedCredential(second.id)).toBe(
      payloadFor("second@gmail.com", "tok-2-refreshed"),
    );
    expect(entries.get(ANTIGRAVITY_NATIVE_CREDENTIAL_TARGET)).toBe(
      payloadFor("first@gmail.com", "tok-1"),
    );
  });
});
