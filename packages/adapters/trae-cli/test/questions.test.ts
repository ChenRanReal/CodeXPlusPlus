import type { CreateElicitationRequest, RequestPermissionRequest } from "@agentclientprotocol/sdk";
import { describe, expect, it } from "vitest";

import {
  traeApprovalEffect,
  traeElicitationResponse,
  traeOtherField,
  traeQuestions,
} from "../src/questions.js";

const request = {
  sessionId: "session",
  toolCall: {
    toolCallId: "call",
    title: "printf",
    kind: "execute",
  },
  options: [
    { optionId: "approved", name: "Yes, proceed", kind: "allow_once" },
    { optionId: "approved-execpolicy-amendment", name: "Don't ask again", kind: "allow_always" },
    { optionId: "abort", name: "No", kind: "reject_once" },
  ],
} as RequestPermissionRequest;

describe("TRAE questions and approvals", () => {
  it("maps the three native approval kinds", () => {
    expect(request.options.map((option) => traeApprovalEffect(option.kind))).toEqual([
      "allowOnce",
      "allowAlways",
      "deny",
    ]);
  });

  it("drops the free-text Other field and returns the selected choice", () => {
    const elicitation = {
      mode: "form",
      message: "Which color?",
      requestedSchema: {
        type: "object",
        properties: {
          question_0: {
            type: "string",
            title: "Color",
            oneOf: [
              { const: "Red", title: "Red" },
              { const: "Blue", title: "Blue" },
            ],
          },
          question_0_custom: { type: "string", title: "Other" },
        },
      },
    } as unknown as CreateElicitationRequest;
    expect(traeOtherField("question_0_custom", "Other")).toBe(true);
    expect(traeQuestions(elicitation).map((question) => question.id)).toEqual(["question_0"]);
    expect(
      traeElicitationResponse(elicitation, {
        type: "question",
        answers: { question_0: ["Blue"] },
      }),
    ).toEqual({ action: "accept", content: { question_0: "Blue" } });
  });
});
