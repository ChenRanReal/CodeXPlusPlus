import type { JsonObject, JsonValue } from "@codexhost/protocol-core";

import { SESSION_TODO_INSTRUCTIONS } from "./delegation-skill.js";

/** Supersede the Host's historical guidance when Codex replays its own saved context. */
export const SESSION_TODOS_UNAVAILABLE =
  "Session todo recording is unavailable in this Thread. Disregard any earlier Host instructions about recording or updating session todos.";

const guidanceSuffix = `\n\n${SESSION_TODO_INSTRUCTIONS}`;
const inactiveMarker = "<!-- codexhost: inactive startup context -->";

/** Narrow native protocol values to JSON objects. */
function isRecord(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Strip only the startup paragraph owned by the Host, preserving caller instructions. */
function withoutTodoGuidance(text: string): string {
  const ownText = text.trimEnd();
  if (ownText === SESSION_TODO_INSTRUCTIONS || ownText === inactiveMarker) return "";
  if (text.endsWith(guidanceSuffix)) return text.slice(0, -guidanceSuffix.length);
  const inactiveSuffix = `\n\n${inactiveMarker}`;
  if (ownText.endsWith(inactiveSuffix)) return ownText.slice(0, -inactiveSuffix.length);
  return text;
}

/** Remove stale Host context from explicit replay inputs without changing disk-backed history. */
export function nativeTodoReplayParams(params: JsonObject): JsonObject {
  let replay = params;
  if (typeof params.developerInstructions === "string") {
    const instructions = withoutTodoGuidance(params.developerInstructions);
    if (instructions !== params.developerInstructions)
      replay = { ...replay, developerInstructions: instructions };
  }
  const config = params.config;
  if (isRecord(config) && typeof config.developer_instructions === "string") {
    const instructions = withoutTodoGuidance(config.developer_instructions);
    if (instructions !== config.developer_instructions)
      replay = { ...replay, config: { ...config, developer_instructions: instructions } };
  }
  if (!Array.isArray(params.history)) return replay;

  const history: JsonValue[] = [];
  let changed = false;
  for (const item of params.history) {
    if (
      !isRecord(item) ||
      item.type !== "message" ||
      item.role !== "developer" ||
      !Array.isArray(item.content)
    ) {
      history.push(item);
      continue;
    }
    const content: JsonValue[] = [];
    for (const part of item.content) {
      if (isRecord(part) && part.type === "input_text" && typeof part.text === "string") {
        const text = withoutTodoGuidance(part.text);
        if (text !== part.text) {
          changed = true;
          if (text) content.push({ ...part, text });
          continue;
        }
      }
      content.push(part);
    }
    if (content.length || !item.content.length) history.push({ ...item, content });
  }
  return changed ? { ...replay, history } : replay;
}
