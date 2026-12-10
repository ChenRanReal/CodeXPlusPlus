// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";

import { createRendererExternalResumeControl } from "../src/renderer-external-resume.js";

function composerWithResumeButton() {
  const composer = document.createElement("section");
  composer.setAttribute("data-codex-composer-root", "");
  composer.innerHTML = `
    <div role="textbox" contenteditable="true" tabindex="0"><p></p></div>
    <button type="button" class="size-token-button-composer" aria-label="Resume" title="Native hint"></button>
  `;
  document.body.append(composer);
  const editor = composer.querySelector<HTMLElement>("[role=textbox]")!;
  const paragraph = editor.querySelector("p")!;
  const button = composer.querySelector("button")!;
  const resume = () => undefined;
  const primaryProps = { supportsMorphing: true, onClick: resume };
  Object.assign(button, {
    __reactFiber$test: {
      return: {
        memoizedProps: primaryProps,
        return: { memoizedProps: { onResume: resume, isResumePending: false } },
      },
    },
  });
  Object.assign(editor, {
    __reactFiber$test: {
      memoizedProps: {
        composerController: {
          insertMentionNodeInRange() {},
          view: {
            dom: editor,
            posAtDOM() {},
            state: {
              doc: {
                childCount: 1,
                firstChild: {
                  isTextblock: true,
                  content: {
                    get size() {
                      return paragraph.textContent.length || paragraph.children.length;
                    },
                  },
                },
              },
              tr: { insertText: (text: string) => text },
            },
            dispatch: (text: string) => {
              paragraph.textContent = text;
            },
          },
        },
      },
    },
  });
  return { composer, editor, paragraph, button, primaryProps };
}

afterEach(() => document.body.replaceChildren());

describe("External Thread Resume control", () => {
  it("offers a localized draft and focuses the original Composer", () => {
    const { composer, button, editor } = composerWithResumeButton();
    const control = createRendererExternalResumeControl(composer);
    control.update("zh-CN");

    expect(button.getAttribute("aria-label")).toBe("编写接续消息");
    expect(button.title).toBe("编写接续消息");
    expect(control.prepareDraft(button, "zh-CN", () => true)).toBe(true);
    expect(editor.textContent).toContain("请继续上一轮任务");
    expect(document.activeElement).toBe(editor);

    control.update(null);
    expect(button.getAttribute("aria-label")).toBe("Resume");
    expect(button.title).toBe("Native hint");
  });

  it("keeps an existing draft with a rich-text node intact", () => {
    const { composer, button, editor, paragraph } = composerWithResumeButton();
    const mention = document.createElement("span");
    paragraph.append(mention);

    const control = createRendererExternalResumeControl(composer);
    expect(control.prepareDraft(button, "en", () => true)).toBe(true);
    expect(paragraph.firstChild).toBe(mention);
    expect(document.activeElement).toBe(editor);
  });

  it("leaves a stale route and a button repurposed by Desktop to their native behavior", () => {
    const { composer, button, editor, primaryProps } = composerWithResumeButton();
    const control = createRendererExternalResumeControl(composer);
    control.update("en");
    expect(control.prepareDraft(button, "en", () => false)).toBe(false);

    primaryProps.onClick = () => undefined;
    button.setAttribute("aria-label", "Send");
    control.update("en");
    expect(control.prepareDraft(button, "en", () => true)).toBe(false);
    expect(button.getAttribute("aria-label")).toBe("Send");
    expect(button.title).toBe("Native hint");
    expect(editor.textContent).toBe("");
  });
});
