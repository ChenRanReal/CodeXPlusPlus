import type {
  CreateElicitationRequest,
  CreateElicitationResponse,
  RequestPermissionRequest,
  RequestPermissionResponse,
} from "@agentclientprotocol/sdk";
import type {
  HostApprovalEffect,
  HostQuestion,
  HostQuestionResponse,
} from "@codexhost/harness-adapter";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function traeApprovalEffect(kind: string | undefined): HostApprovalEffect {
  if (kind === "allow_always") return "allowAlways";
  if (kind === "allow_session") return "allowForSession";
  if (kind === "reject_once" || kind === "reject_always") return "deny";
  return "allowOnce";
}

export function traePlanText(request: RequestPermissionRequest): string | undefined {
  const raw = request.toolCall.rawInput;
  if (!isRecord(raw)) return undefined;
  if (request.toolCall.kind !== "switch_mode") return undefined;
  return typeof raw.proposed_plan === "string" && raw.proposed_plan.trim()
    ? raw.proposed_plan
    : "批准后切回工作区编辑并继续";
}

export function traePermissionResponse(
  request: RequestPermissionRequest,
  actionId: string,
): RequestPermissionResponse {
  const option = request.options.find((entry) => entry.optionId === actionId);
  if (!option) return { outcome: { outcome: "cancelled" } };
  return { outcome: { outcome: "selected", optionId: option.optionId } };
}

export function traePermissionAllows(request: RequestPermissionRequest, actionId: string): boolean {
  const option = request.options.find((entry) => entry.optionId === actionId);
  return option !== undefined && traeApprovalEffect(option.kind) !== "deny";
}

export function traeOtherField(key: string, title: string | null | undefined): boolean {
  if (key.endsWith("_custom")) return true;
  return title?.trim().toLowerCase() === "other";
}

export function traeQuestions(request: CreateElicitationRequest): HostQuestion[] {
  if (
    request.mode !== "form" ||
    !request.requestedSchema ||
    typeof request.requestedSchema !== "object"
  ) {
    return [];
  }
  const schema = request.requestedSchema as {
    properties?: Record<
      string,
      {
        type?: string;
        title?: string | null;
        oneOf?: Array<{ const?: string; title?: string | null }> | null;
      }
    >;
    required?: string[] | null;
  };
  const properties = schema.properties ?? {};
  const required = schema.required ?? [];
  const questions: HostQuestion[] = [];
  for (const [key, property] of Object.entries(properties)) {
    const title = "title" in property && typeof property.title === "string" ? property.title : "";
    if (traeOtherField(key, title)) continue;
    const prompt = request.message.trim() || title || key;
    const options =
      property.type === "string" && property.oneOf
        ? property.oneOf.flatMap((item) =>
            typeof item.const === "string"
              ? [{ value: item.const, label: item.title?.trim() || item.const }]
              : [],
          )
        : [];
    if (options.length > 0) {
      questions.push({
        id: key,
        type: "choice",
        prompt,
        options,
        multiple: false,
        allowOther: false,
        optional: !required.includes(key),
      });
    } else {
      questions.push({
        id: key,
        type: "text",
        prompt,
        multiline: false,
        secret: false,
        optional: !required.includes(key),
      });
    }
  }
  return questions;
}

export function traeElicitationResponse(
  request: CreateElicitationRequest,
  response: HostQuestionResponse,
): CreateElicitationResponse {
  if (response.cancelled) return { action: "cancel" };
  const content: Record<string, string> = {};
  for (const question of traeQuestions(request)) {
    const answer = response.answers[question.id]?.[0];
    if (answer !== undefined) content[question.id] = answer;
  }
  return { action: "accept", content };
}
