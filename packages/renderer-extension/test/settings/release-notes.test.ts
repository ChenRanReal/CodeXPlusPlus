import { describe, expect, it } from "vitest";

import { createReleaseNotesElement } from "../../src/settings/release-notes.js";

class FakeElement {
  readonly children: unknown[] = [];
  readonly attributes = new Map<string, string>();
  className = "";
  textContent = "";

  constructor(
    readonly tagName: string,
    readonly ownerDocument: FakeDocument,
  ) {}

  append(...nodes: unknown[]): void {
    this.children.push(...nodes);
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }
}

class FakeDocument {
  createElement(tagName: string): FakeElement {
    return new FakeElement(tagName, this);
  }
}

function descendants(root: FakeElement): FakeElement[] {
  return [
    root,
    ...root.children.flatMap((child) => (child instanceof FakeElement ? descendants(child) : [])),
  ];
}

function visibleText(root: FakeElement): string {
  const parts: string[] = [];
  const walk = (node: unknown): void => {
    if (typeof node === "string") {
      if (node) parts.push(node);
      return;
    }
    if (!(node instanceof FakeElement)) return;
    if (node.children.length === 0) {
      if (node.textContent) parts.push(node.textContent);
      return;
    }
    for (const child of node.children) walk(child);
  };
  walk(root);
  return parts.join(" ");
}

function render(markdown: string): FakeElement {
  return createReleaseNotesElement(
    new FakeDocument() as unknown as Document,
    markdown,
  ) as unknown as FakeElement;
}

describe("Release notes Markdown", () => {
  it("renders inline code, emphasis, links, and ordered lists", () => {
    const root = render(
      [
        "Use `npm` and **restart** after installing CodexHost.",
        "",
        "1. Download the package",
        "2. Open [Releases](https://github.com/BytePioneer-AI/codex-host/releases)",
      ].join("\n"),
    );

    expect(root.children.map((child) => (child as FakeElement).tagName)).toEqual(["p", "ol"]);
    const code = descendants(root).find((element) => element.tagName === "code");
    expect(code?.textContent).toBe("npm");
    expect(visibleText(root)).toContain("after installing CodeX++.");
    const strong = descendants(root).find((element) => element.tagName === "strong");
    expect(strong?.textContent).toBe("restart");
    const link = descendants(root).find((element) => element.tagName === "a");
    expect(link?.textContent).toBe("Releases");
    expect(link?.attributes.get("href")).toBe(
      "https://github.com/BytePioneer-AI/codex-host/releases",
    );
    expect(link?.attributes.get("target")).toBe("_blank");
    expect(link?.attributes.get("rel")).toBe("noopener noreferrer");
  });

  it("offers legacy commands for copying without displaying the old product name", async () => {
    const command = "npm install -g @codexhost/cli@latest";
    const document = new FakeDocument();
    const copied: string[] = [];
    Object.assign(document, {
      defaultView: {
        navigator: {
          clipboard: {
            writeText: async (text: string) => {
              copied.push(text);
            },
          },
        },
      },
    });
    const root = createReleaseNotesElement(
      document as unknown as Document,
      `Install with \`${command}\`.\n\n\`\`\`sh\n${command}\n\`\`\``,
    ) as unknown as FakeElement;
    const buttons = descendants(root).filter((element) => element.tagName === "button");
    expect(buttons).toHaveLength(2);
    expect(visibleText(root)).not.toMatch(/codexhost/iu);
    for (const button of buttons)
      await (button as unknown as { onclick(): Promise<void> }).onclick();
    expect(copied).toEqual([command, command]);
  });

  it("renders release-note blockquotes and does not create unsafe links", () => {
    const root = render(
      [
        "> **Note / 提示**: Linux x64/ARM64 users install via npm.",
        ">",
        "> See [the release](javascript:alert(1)).",
        "---",
      ].join("\n"),
    );

    expect(root.children.map((child) => (child as FakeElement).tagName)).toEqual([
      "blockquote",
      "hr",
    ]);
    const blockquote = descendants(root).find((element) => element.tagName === "blockquote");
    expect(visibleText(blockquote as FakeElement)).toContain("Note / 提示");
    expect(descendants(root).some((element) => element.tagName === "a")).toBe(false);
    expect(visibleText(root)).toContain("the release");
    expect(visibleText(root)).not.toContain("> ");
  });
});
