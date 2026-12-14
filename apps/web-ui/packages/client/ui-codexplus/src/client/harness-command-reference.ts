/** The Host restores this public carrier after Web attachment context is prepared. */
import { harnessCommandMentionPath } from "@codexplus/shared-contracts";

export const HARNESS_COMMAND_SOURCE = "codexplus-native";

export function harnessCommandReference(invocation: string) {
  const path = harnessCommandMentionPath(invocation);
  const label = invocation.replace(/[\[\]\r\n]/gu, " ");
  const ref = `[@${label}](${path})`;
  return { source: HARNESS_COMMAND_SOURCE, ref, label: invocation, clipboardText: ref };
}
