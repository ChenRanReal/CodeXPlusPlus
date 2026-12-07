import { describe, expect, it, vi } from "vitest";

import { reconcileComposerNativeControls } from "../src/renderer-composer-dom.js";
import type { ComposerAgentControl } from "../src/renderer-composer-dom.js";
import {
  changedCurrentAccountHarnesses,
  composerAccountPickerView,
  planComposerAccountSwitch,
} from "../src/renderer-account-picker.js";

const recovered = { id: "a", label: "recovered@example.com", signedIn: true, current: true };
const backup = { id: "b", label: "backup@example.com", signedIn: true, current: false };
const pending = { id: "pending", label: "待登录", signedIn: false, current: false };
const accounts = [recovered, backup, pending];

describe("composer account picker", () => {
  it("shows the current account only when a harness has two signed-in accounts", () => {
    expect(
      composerAccountPickerView({
        agent: "antigravity",
        phase: "draft",
        locale: "zh-CN",
        disabled: false,
        accounts,
      }),
    ).toMatchObject({
      visible: true,
      label: "recovered@example.com",
      hint: "",
      choices: [
        { id: "a", current: true },
        { id: "b", current: false },
      ],
    });
    expect(
      composerAccountPickerView({
        agent: "antigravity",
        phase: "locked",
        locale: "zh-CN",
        disabled: false,
        accounts,
      }).hint,
    ).toBe("切换后开始新对话");
    expect(
      composerAccountPickerView({
        agent: "codex",
        phase: "draft",
        locale: "en",
        disabled: false,
        accounts,
      }).visible,
    ).toBe(false);
    expect(
      composerAccountPickerView({
        agent: "antigravity",
        phase: "draft",
        locale: "en",
        disabled: false,
        accounts: accounts.slice(0, 1),
      }).visible,
    ).toBe(false);
  });

  it("plans a draft switch or a new chat, and ignores the account already in use", () => {
    expect(
      planComposerAccountSwitch({
        agent: "antigravity",
        phase: "draft",
        switching: false,
        currentAccountId: "b",
        accountId: "a",
      }),
    ).toBe("draft");
    expect(
      planComposerAccountSwitch({
        agent: "antigravity",
        phase: "locked",
        switching: false,
        currentAccountId: "b",
        accountId: "a",
      }),
    ).toBe("new-thread");
    expect(
      planComposerAccountSwitch({
        agent: "antigravity",
        phase: "draft",
        switching: false,
        currentAccountId: "a",
        accountId: "a",
      }),
    ).toBe("ignore");
    expect(
      planComposerAccountSwitch({
        agent: "antigravity",
        phase: "draft",
        switching: true,
        accountId: "a",
      }),
    ).toBe("ignore");
  });

  it("notices when the signed-in current account changes", () => {
    const before = [{ harnessId: "antigravity", accounts }];
    const after = [
      {
        harnessId: "antigravity",
        accounts: [{ ...recovered, current: false }, { ...backup, current: true }, pending],
      },
    ];
    expect(changedCurrentAccountHarnesses(before, after)).toEqual(["antigravity"]);
    expect(changedCurrentAccountHarnesses(before, before)).toEqual([]);
  });

  it("keeps the composer footer as model then harness", () => {
    const voice = {
      type: "button",
      hasAttribute: () => false,
      getAttribute: (name: string) => (name === "aria-label" ? "Dictation" : null),
      contains: () => false,
    };
    const send = {
      type: "submit",
      isConnected: true,
      hasAttribute: () => false,
      getAttribute: (name: string) => (name === "aria-label" ? "Send" : null),
      contains: () => false,
      compareDocumentPosition: () => 2,
    };
    const insertBefore = vi.fn();
    const toolbar = {
      children: [voice, send],
      querySelectorAll: () => [voice, send],
      insertBefore,
      isConnected: true,
    };
    Object.assign(voice, { parentElement: toolbar });
    Object.assign(send, { parentElement: toolbar });
    const modelRoot = { parentElement: toolbar, nextElementSibling: send };
    const agentRoot = { parentElement: toolbar, nextElementSibling: send };
    const control = {
      composer: {
        querySelectorAll: () => [],
        contains: () => true,
        closest: () => null,
        querySelector: () => null,
      },
      sendButton: send,
      root: agentRoot,
      picker: { root: agentRoot },
      modelPicker: { root: modelRoot, trigger: {} },
      nativeModelControl: null,
      nativePermissionModeControl: null,
      credits: { anchor: null, place: vi.fn(), root: { remove: vi.fn() } },
      usage: { anchor: null, place: vi.fn(), root: { remove: vi.fn() } },
    } as unknown as ComposerAgentControl;

    reconcileComposerNativeControls(control, true, false);

    expect(insertBefore.mock.calls.map((call) => call[0])).toEqual([modelRoot, agentRoot]);
    expect(insertBefore.mock.calls.every((call) => call[1] === voice)).toBe(true);
  });
});
