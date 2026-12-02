import { describe, expect, it } from "vitest";

import { pickedWorkspaceDirectory } from "../src/settings/host-schedules-page.js";

describe("pickedWorkspaceDirectory", () => {
  it("uses the folder that was chosen, not a file inside it", () => {
    expect(pickedWorkspaceDirectory("D:\\Project\\iLab_dev\\src\\a.ts", "iLab_dev/src/a.ts")).toBe(
      "D:\\Project\\iLab_dev",
    );
    expect(pickedWorkspaceDirectory("/home/me/proj/src/a.ts", "proj/src/a.ts")).toBe(
      "/home/me/proj",
    );
    expect(pickedWorkspaceDirectory("D:\\Project\\iLab_dev\\readme.md", "iLab_dev/readme.md")).toBe(
      "D:\\Project\\iLab_dev",
    );
  });

  it("rejects a path that does not contain the picked file", () => {
    expect(pickedWorkspaceDirectory("D:\\Project\\other\\a.ts", "iLab_dev/src/a.ts")).toBeNull();
  });
});
