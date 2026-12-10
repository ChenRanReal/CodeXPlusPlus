import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

/** Remove the old Host prefix from model input while preserving the native Session log. */
const legacyContextFilter = String.raw`export default function(pi) {
  const start = "Use the executable in CODEXHOST_CLI_PATH with your native shell to record session todos when your reply lists follow-up actions for the user,";
  const end = "Session todos are reminders. Explicit assignments for Worktree execution use codexhost task add.\n\n";
  const strip = (text) => {
    if (typeof text !== "string" || !text.startsWith(start)) return text;
    const boundary = text.indexOf(end);
    if (boundary < 0 || !text.slice(0, boundary).includes("Run user_todo_list first.")) return text;
    return text.slice(boundary + end.length);
  };
  pi.on("context", ({ messages }) => ({
    messages: messages.map((message) => {
      if (message.role !== "user") return message;
      if (typeof message.content === "string") {
        const content = strip(message.content);
        return content === message.content ? message : { ...message, content };
      }
      if (!Array.isArray(message.content)) return message;
      const [first, ...rest] = message.content;
      if (first?.type !== "text") return message;
      const text = strip(first.text);
      return text === first.text ? message : { ...message, content: [{ ...first, text }, ...rest] };
    }),
  }));
}
`;

/** Materialize the Pi prompt as a CLI resource, including for Windows .cmd launchers. */
export function ensurePiStartupPrompt(
  text: string,
  environment: NodeJS.ProcessEnv,
): Promise<string> {
  return writePromptResource(text, ".md", environment);
}

/** Install the compatibility filter only when Pi will load an existing Session. */
export function ensurePiLegacyContextFilter(environment: NodeJS.ProcessEnv): Promise<string> {
  return writePromptResource(legacyContextFilter, ".mjs", environment);
}

/** Publish an immutable resource shared by Pi processes with identical startup context. */
async function writePromptResource(
  text: string,
  extension: ".md" | ".mjs",
  environment: NodeJS.ProcessEnv,
): Promise<string> {
  const digest = createHash("sha256").update(text).digest("hex");
  const root =
    environment.CODEXHOST_DATA_DIR ??
    path.join(environment.HOME ?? environment.USERPROFILE ?? homedir(), ".codexhost");
  const directory = path.resolve(root, "pi", "startup-prompts");
  const file = path.join(directory, `${digest}${extension}`);
  if ((await readFile(file, "utf8").catch(() => "")) === text) return file;

  await mkdir(directory, { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, text, { flag: "wx", mode: 0o600 });
    try {
      await rename(temporary, file);
    } catch (error) {
      // Another Pi process can publish the same resource while this process starts.
      if ((await readFile(file, "utf8").catch(() => "")) !== text) throw error;
    }
  } finally {
    await rm(temporary, { force: true });
  }
  return file;
}
