import { describe, expect, it, vi } from "vitest";

import { projectQoderAccount } from "../src/qoder-account.js";
import { QoderAdapter } from "../src/qoder-adapter.js";
import type { QoderSdkDaemon, QoderStartDaemon } from "../src/qoder-daemon-pool.js";
import type { QoderQuery } from "../src/qoder-sdk-types.js";

describe("Qoder account quota", () => {
  it("queries native quota and identity, closes the probe, and isolates failures", async () => {
    const getUsageInfo = vi.fn(async (): Promise<unknown> => ({
      userQuota: { used: 20, total: 100, percentage: 20 },
    }));
    const accountInfo = vi.fn(async () => ({ email: "dev@example.com" }));
    const close = vi.fn(async () => undefined);
    const iterator = vi.fn(() => ({
      next: async () => ({ done: true as const, value: undefined }),
    }));
    const probe: QoderQuery = {
      getUsageInfo,
      accountInfo,
      close,
      interrupt: async () => undefined,
      [Symbol.asyncIterator]: iterator,
    };
    const queryFactory = vi.fn(() => probe);
    const adapter = new QoderAdapter({
      environment: {},
      queryFactory,
      resolveExecutable: () => "/test/qodercli",
    });
    await expect(adapter.inspectAccount()).resolves.toMatchObject({
      email: "dev@example.com",
      credits: { usedPercent: 20 },
    });
    expect(getUsageInfo).toHaveBeenCalledOnce();
    expect(accountInfo).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(iterator).not.toHaveBeenCalled();
    getUsageInfo.mockRejectedValueOnce(new Error("native quota unavailable"));
    await expect(adapter.inspectAccount()).resolves.toBeNull();
    expect(close).toHaveBeenCalledTimes(2);
  });

  it("projects plan credits and a shared package without inventing a percent", () => {
    expect(
      projectQoderAccount(
        {
          userQuota: { used: 20, total: 100, percentage: 20, unit: "credits" },
          orgResourcePackage: { available: true, used: 1, cap: 4, percentage: 25 },
          userType: "pro",
        },
        { email: "dev@example.com" },
      ),
    ).toMatchObject({
      email: "dev@example.com",
      plan: "pro",
      credits: {
        used: 20,
        limit: 100,
        unit: "credits",
        label: "Plan credits",
        productUsage: [{ product: "Shared resource credits", used: 1, limit: 4, unit: "credits" }],
      },
    });
    expect(projectQoderAccount({}, {})).toBeNull();
  });

  it("reads Windows Qoder CN quota from the native worker's account plane", async () => {
    const workerPath = "C:\\test\\qoder-worker-runtime.obf.mjs";
    const startDaemon: QoderStartDaemon = async ({ launchMode, pathToQoderWorkerRuntime }) => {
      expect(launchMode).toBe("worker");
      expect(pathToQoderWorkerRuntime).toBe(workerPath);
      return {
        async getUsageInfo() {
          return { userQuota: { used: 20, total: 100, percentage: 20 } };
        },
        async accountInfo() {
          return { email: "dev@example.com" };
        },
        async stop() {},
      } as unknown as QoderSdkDaemon;
    };
    const adapter = new QoderAdapter({
      variant: "cn",
      platform: "win32",
      accountWorkerPath: workerPath,
      startDaemon,
      resolveExecutable: () => "C:\\test\\qoderclicn.exe",
    });

    try {
      await expect(adapter.inspectAccount()).resolves.toMatchObject({
        email: "dev@example.com",
        credits: { used: 20, limit: 100, usedPercent: 20 },
      });
    } finally {
      await adapter.close();
    }
  });

  it("keeps a zero plan cap instead of dropping the quantity", () => {
    expect(
      projectQoderAccount(
        {
          userType: "teams",
          userQuota: { used: 0, total: 0, percentage: 0, unit: "credits" },
          orgResourcePackage: {
            available: true,
            used: 3,
            cap: 26000,
            percentage: 1,
            unit: "credits",
          },
        },
        { email: "dev@example.com" },
      ),
    ).toMatchObject({
      plan: "teams",
      credits: {
        used: 0,
        limit: 0,
        unit: "credits",
        label: "Plan credits",
        usedPercent: 0,
        productUsage: [
          {
            product: "Shared resource credits",
            used: 3,
            limit: 26000,
            unit: "credits",
            usagePercent: 1,
          },
        ],
      },
    });
  });

  it("projects Qoder CN account name identity and addOnQuota credits", () => {
    expect(
      projectQoderAccount(
        {
          userType: "personal_standard",
          totalUsagePercentage: 0,
          userQuota: { used: 0, total: 0, percentage: 0, unit: "credits" },
          addOnQuota: { used: 0, total: 400, percentage: 0, unit: "credits" },
        },
        { userId: "uid-1", name: "dev@example.com" },
      ),
    ).toMatchObject({
      email: "dev@example.com",
      plan: "personal_standard",
      credits: {
        used: 0,
        limit: 0,
        label: "Plan credits",
        productUsage: [
          {
            product: "Add-on credits",
            used: 0,
            limit: 400,
            unit: "credits",
            usagePercent: 0,
          },
        ],
      },
    });
    expect(
      projectQoderAccount(
        { userQuota: { used: 10, total: 100, percentage: 10, unit: "credits" } },
        { userId: "uid-2", name: "Alice" },
      ),
    ).toMatchObject({
      label: "Alice",
    });
  });
});
