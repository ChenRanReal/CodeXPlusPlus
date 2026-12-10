import type { LoadSessionResponse, SessionUpdate } from "@agentclientprotocol/sdk";

import type { GrokTransportEvent } from "./acp-transport.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reconstructs native turn boundaries from ACP history pages, newest page first. */
export async function readGrokAcpTurnHistory({
  sessionId,
  load,
  list,
  project,
}: {
  sessionId: string;
  load: () => Promise<LoadSessionResponse>;
  list: (cursor: string) => Promise<unknown>;
  project: (update: SessionUpdate, metadata?: Record<string, unknown>) => GrokTransportEvent | null;
}): Promise<GrokTransportEvent[]> {
  const { _meta } = await load();
  let cursor = _meta?.["x.ai/session/turnsBackwardsCursor"];
  if (cursor == null && _meta?.["x.ai/session/turnCount"] === 0) return [];

  const pages: GrokTransportEvent[][] = [];
  const seen = new Set<string>();
  while (cursor !== null) {
    if (typeof cursor !== "string" || !cursor || seen.has(cursor)) {
      throw new Error("Grok returned an invalid Turn history cursor");
    }
    seen.add(cursor);
    const page = await list(cursor);
    if (!isRecord(page) || !Array.isArray(page.data)) {
      throw new Error("Grok returned an invalid Turn history page");
    }
    const events: GrokTransportEvent[] = [];
    for (const turn of page.data) {
      if (
        !isRecord(turn) ||
        typeof turn.id !== "string" ||
        !turn.id ||
        !Array.isArray(turn.items)
      ) {
        throw new Error("Grok returned a Turn without native history");
      }
      let terminal: Extract<GrokTransportEvent, { type: "turn.completed" }> | undefined;
      for (const item of turn.items) {
        if (!isRecord(item) || item.type !== "update" || item.sessionId !== sessionId) continue;
        if (!isRecord(item.update)) continue;
        const metadata = isRecord(item._meta) ? item._meta : undefined;
        const event = project(item.update as SessionUpdate, metadata);
        if (event?.type === "turn.completed") terminal = event;
        else if (event) events.push(metadata ? { ...event, metadata } : event);
      }
      // Unified pages provide the stored Turn identity independently of the prompt result.
      events.push({ ...terminal, type: "turn.completed", nativeTurnKey: turn.id });
    }
    pages.push(events);
    cursor = page.nextCursor;
  }
  return pages.reverse().flat();
}
