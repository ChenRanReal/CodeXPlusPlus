import { consumesNextArgument } from "./delegation-cli-options.js";

const MESSAGE_VIEW_HELP = `The messages view returns Turns newest first, with user messages before each Turn's final Agent reply. Intermediate commentary is omitted; terminal Turns without a final marker use their last nonempty Agent message. Running Turns contain only user input. Each Turn includes turnNumber and status, even without messages.
--from and --to are inclusive absolute Turn numbers, starting at 1, and require --view messages. Neither: latest 10 Turns. Only --from n: n through latest. Only --to m: the latest 10 Turns ending at m. Bounds are intersected with existing Turns (to is clamped before choosing the default from); an empty range returns from=null and to=null. from>to, non-integers and values below 1 are invalid. At most 50 Turns may be returned; larger effective ranges are rejected. Text per Turn is not truncated.
The response includes totalTurns (before message filtering), from, to and turns. Turn numbers stay fixed when new Turns are appended; use an older --to to read earlier context, or omit both bounds to read the latest context.
Text messages output starts with totalTurns/from/to, then Thread metadata and ---; each Turn has a #<turnNumber> <status> section with verbatim user and final reply text. Compact result output keeps the latest nonempty progress while running, omitted once stopped.`;

const COMMAND_HELP = {
  "host info": `codexhost host info [--refresh true|false] [--format json|compact|text]
Read this Host's environment, tools and workspace defaults. Cached observations expire after 60 seconds.`,
  "project list": `codexhost project list [--query <text>] [--offset <n>] [--limit <n>] [--refresh true|false] [--format json|compact|text]
Discover projects under this Host's configured roots. Returns live project metadata and pagination; no static project registry is required.`,
  "thread file": `codexhost thread file <thread> --path <file> [--offset <n>] [--limit <bytes>] [--revision <revision>] [--format json|compact|text]
Read a file explicitly linked in the latest final report, inside the Thread workspace. Returns a base64 chunk, revision, nextOffset and eof. Continue with the returned revision; restart if it changes. Maximum chunk size is 1 MiB. Read through the execution Host.`,
  "client add": `codexhost client add <name> [--scope read|dispatch]
Register a named external client for HTTP/MCP or a separate CLI identity. Normal same-user CLI calls authenticate automatically and do not need registration. Prints the client token once; it is not stored in a readable form and cannot be shown again.
The client sets CODEXHOST_CLIENT_TOKEN (or CODEXHOST_CLIENT_TOKEN_FILE) and then uses the same delegate, thread and harness commands, or the MCP endpoint, against the external client listener (127.0.0.1:4398 unless CODEXHOST_EXTERNAL_CLIENT_PORT says otherwise).
Names use lowercase letters, digits and hyphens; local-cli is reserved.
--scope read allows host info, project list, harness list and inspect, thread read, file, wait, list and watches, and events only. dispatch (default) also allows delegate start and thread send, answer, export, cancel and watch; a read client gets FORBIDDEN for those.`,
  "client set": `codexhost client set <name> --scope read|dispatch
Change a client's scope. Takes effect on its next request; the token stays the same.`,
  events: `codexhost events [--after <id>] [--limit <n>] [--follow true|false]
For external clients: read the client's event log. Without --after, every retained event is returned, oldest first; keep the cursor to read only new ones. An event reports that a Thread the client watches stopped (outcome, Thread, Turn, Harness, deep link, references); it never carries Thread content, so read the Thread for results.
Without --follow, prints {events, cursor} once; pass cursor back as --after. With --follow true, prints one JSON line per event until interrupted.
Events are kept for 7 days (CODEXHOST_CLIENT_EVENT_RETENTION_DAYS). CURSOR_EXPIRED means older events were removed: reconcile with thread list --client <name>.
The listener also serves GET /v1/events as server-sent events (resume with Last-Event-ID) and POST /v1/events/poll for long-polling.`,
  "client list": `codexhost client list
List registered external clients with their registration time and scope. Tokens are never shown.`,
  "client remove": `codexhost client remove <name>
Revoke a client immediately. Its later requests are rejected with UNAUTHORIZED and its open event streams are closed. Threads it started remain.`,
  "harness list": `codexhost harness list [--format json|compact|text]
List Harnesses available in the active Runtime.`,
  "harness inspect": `codexhost harness inspect <harness> [--cwd <path>] [--refresh true|false] [--format json|compact|text]
Read available Models, native defaults, Thinking options, and configuration capabilities.
Use the returned Model and Thinking IDs for explicit selections.
Copy the displayed ID into --model. Advertised tiers use ~fast for Fast or ~ultrafast for Ultrafast. In JSON, a Fast variant is listed under fastModel.id.`,
  "delegate start": `codexhost delegate start (--harness <id> | --agent <id>) (--task <text> | --task-file <path|->) [--task-name <name>] [--cwd <path>] [--worktree <branch>] [--base <ref>] [--model <id>] [--thinking <option-id>] [--parent-thread <thread>] [--request-id <id>] [--ref <uri>]... [--watch true|false] [--watch-timeout-ms <n>] [--format json|compact|text]
Create an independent child Thread, submit the task, and return immediately.
--task and --task-file are mutually exclusive. Prefer --task-file <path> (a UTF-8 file) for multiline or special-character text, especially on Windows. --task-file reads UTF-8 from a file, or piped stdin for -; maximum 262144 bytes (256 KiB) before removing one final LF or CRLF. Other whitespace and special characters are preserved; empty/whitespace-only input is rejected. Terminal stdin is rejected: pass a file path or pipe stdin (avoid shell heredocs on Windows). --task is unchanged.
--agent starts the child as a named agent: the Harness comes from the agent unless --harness says otherwise, and the task is prefixed with the agent's instructions and its active memory. The task itself is passed last and unchanged. Options given explicitly win over the agent's own defaults. The child Thread may then write that agent's memory (as pending entries).
--task-name supplies a short subtask name (1-120 characters); otherwise the first task line is used.
The child title is the subtask name only, fixed at creation; parent titles are not appended. Existing Threads are not renamed.
Use a Model ID from harness inspect. Suffixes such as gpt-6.2-sol~fast and gpt-6.2-sol~ultrafast select advertised tiers; otherwise the suffix is literal.
Omit --model and --thinking to use the configured delegation defaults, or the Harness native defaults when unset.
--cwd overrides the child workspace; a relative path resolves against the caller process cwd. Otherwise use the resolved parent Thread workspace, then the Host Runtime process cwd.
--worktree creates a new branch and workspace at <main-repository>.worktrees/<sanitized-branch>, then uses it as the child cwd. The source is --cwd, or the caller process cwd when omitted (not the parent Thread workspace).
--base requires --worktree and defaults to that source checkout's HEAD commit, including detached HEAD. JSON and compact responses add worktree {path, branch, base}, where base is the resolved commit SHA. Existing branches/directories, merges, rebases, unmerged indexes, non-Git cwd and unresolved bases are rejected. Uncommitted source changes are not copied.
No automatic merge or cleanup is performed; --request-id does not reuse an existing worktree or branch. If creation or the Runtime request fails after creating artifacts, the error reports any retained worktree/branch in details.worktree (worktreeRetained=true); a failed response can still mean the child started.
--parent-thread overrides caller inference. PARENT_THREAD_AMBIGUOUS requires an explicit parent.
Reuse --request-id for an idempotent retry. Identical recent parent/target/task/configuration requests are also deduplicated briefly.
--watch true also registers thread watch on the child with the resolved parent as the notified Thread; the response's watch field reports whether it was registered.
--ref records where the work came from, such as an issue URL; repeat it for several. Absolute URIs only, at most 16 per Thread; credentials in a URI are removed. A child inherits its parent Thread's references.
An external client that omits --parent-thread starts the work as itself (parent client:<name>) and must pass --cwd.
The response confirms cwd and parent. Use its Thread reference with thread read, wait, send, cancel, or watch.`,
  "thread handoff": `codexhost thread handoff <thread> --harness <id> [--note <text> | --note-file <path|->] [--format json|compact|text]
Keep this external Thread and continue it on another external Harness in the same directory. The previous Harness's native session is parked. Handing back to it resumes that session and sends only what happened in between. The note is the visible Turn; the handoff file is context delivered ahead of it.
Official Codex threads cannot change Harness in place. Stop a running turn and answer a pending question first. Subagent, side-chat and ephemeral threads cannot be handed off.`,
  "thread send": `codexhost thread send <thread> (--message <text> | --message-file <path|->) [--interrupt] [--steer true|false] [--expected-turn <turn-id>] [--watch true|false] [--watch-timeout-ms <n>] [--format json|compact|text]
Start a new Turn in a writable Thread and return after submission.
--message and --message-file are mutually exclusive. Prefer --message-file <path> (a UTF-8 file) for multiline or special-character text, especially on Windows. --message-file reads UTF-8 from a file, or piped stdin for -; maximum 262144 bytes (256 KiB) before removing one final LF or CRLF. Other whitespace and special characters are preserved; empty/whitespace-only input is rejected. Terminal stdin is rejected: pass a file path or pipe stdin (avoid shell heredocs on Windows). --message is unchanged.
Without --interrupt or --steer true, THREAD_BUSY means the current Turn is still active. Messages are not queued.
--interrupt cancels an active Turn and confirms it stopped before sending (30 s stop timeout); an idle Thread is sent normally. Cancellation failure/timeout sends nothing. It preserves existing watches, suppressing the temporary stop notification; it never retries or queues a failed send.
--steer true and --interrupt true are mutually exclusive; asking for both is rejected before any request.
--steer true uses the same adjustment operation as Desktop: native steering where supported, otherwise stop and resend. An idle Thread starts a new Turn. Omitted or false keeps the busy rejection above.
--expected-turn <turn-id> guards against stale writes: if the Thread's latest Turn ID no longer matches, the send is rejected with STALE_THREAD_STATE before cancelling or starting anything.
Success confirms acceptance, not execution in the current Turn or task completion. Use read/wait to observe the result.
--watch true registers a watch only after sending succeeds, notifying the resolved caller (CODEXHOST_THREAD_ID, then CODEX_THREAD_ID; otherwise the external client itself). The response's watch field has the same shape as delegate start: watching/alreadyTerminal, or notRegistered with a reason, including a missing caller. --watch-timeout-ms requires --watch true and defaults to 1740000 (29 min).`,
  "thread cancel": `codexhost thread cancel <thread> [--format json|compact|text]
Request cancellation of the active Turn while preserving the Thread and history.
Accepted cancellation also removes all watches on that Thread; thread send --interrupt instead preserves them.
cancelled=true (compact: cancelRequested=true) means the cancellation request was accepted. Read or wait to confirm the terminal state. An idle Thread returns false.`,
  "thread read": `codexhost thread read <thread> [--host <hostId>] [--view result|messages] [--from <n>] [--to <m>] [--changes] [--format json|compact|text]
Read immediately without starting a Turn. Accepts thread://<id>?hostId=<encoded-host-id> or --host with a bare ID. Explicit remote Hosts use the existing Desktop connection, never local fallback. Requires updated local and remote codexhost; remote send/wait/watch are not supported.
--changes includes a read-only Git summary (branch, head, staged, modified, untracked) of the local Thread workspace without modifying files.
pendingQuestions lists the unanswered Questions, with interaction ID, Turn, kind, and native question data in request; an empty list means none. No watch is needed to read or answer them.
The default result view reports the latest Turn's status and result. Text result output shows Thread metadata, then --- and verbatim result text. Full JSON retains the complete snapshot. Tool calls/output, file activity, and reasoning are not included.
${MESSAGE_VIEW_HELP}`,
  "thread export": `codexhost thread export <thread> [--out <path>] [--format json|compact|text]
Rarely needed: debugging only. Exports the full Thread to a JSON file and returns its path.`,
  "thread wait": `codexhost thread wait <thread>... [--when any|all] [--timeout-ms <n>] [--view result|messages] [--from <n>] [--to <m>] [--format json|compact|text]
Wait until the Thread is terminal, is waiting for an answer, or the timeout expires (default 30000 ms), then return the same snapshot as thread read plus timedOut.
Pass multiple Threads (up to 16) with optional --when any|all (default any) to wait on a batch together; returns {when, timedOut, readyThreadIds, threads} (compact uses ready links).
A pending Question returns immediately with timedOut=false; an asynchronous Question may let the Turn keep working. timedOut=true is a running checkpoint: the child keeps running. The response already includes the result when available; another read is unnecessary unless more information is needed.
${MESSAGE_VIEW_HELP}`,
  "thread answer": `codexhost thread answer <thread> --interaction <id> --answers-file <file> [--format json|compact]
Answer one pending Question request reported by thread read in pendingQuestions, and let the original Turn continue.
--interaction is the opaque interactionId reported by read. --answers-file contains the existing reply result for kind=requestUserInput, for example {"answers":{"decision":{"answers":["Continue"]}}}. For kind=requestUserInputAsync, each entry is one question: read request.title and request.options and submit {"answer":"Continue"}. Native async questions follow the client channel: answers steer the current active Turn, or start a Turn when idle; the original question need not belong to the current Turn.
Read pendingQuestions[].request for the original prompts and option labels. Reply interpretation, cancellation, and invalid-input behavior belong to the existing handler, just as for Desktop. Do not assume a rejected reply can be retried; read the Thread again.
QUESTION_NOT_PENDING means the interaction ID is unknown, already answered by the user or another caller, cancelled, expired, or from a finished Turn or retired Runtime.
The reply is submitted to the existing request handler, and the same Question closes in Desktop. The receipt means the answer was accepted, not that the delegated work succeeded: read or wait for the outcome.`,
  "thread watch": `codexhost thread watch <thread> [--notify <thread>] [--timeout-ms <n>] [--format json|compact|text]
Ask the Host to notify one Thread, once, when the watched Thread stops or waits for an answer. Returns immediately; no waiting or polling by the caller is needed, and the caller may end its Turn.
--notify defaults to the calling Thread when it is identified (CODEXHOST_THREAD_ID, or CODEX_THREAD_ID in native Codex); for an external client it defaults to the client, and the notification becomes an event in its log (see codexhost events). Otherwise it is required. delegate start reports the caller as its parent.
The notification starts a new Turn in the notified Thread with the watched Thread's link and outcome: completed, failed, interrupted, needsInput, timedOut, unreadable, or notFound. It reports execution state only and asks the notified agent to read each Thread's result before continuing.
Link labels use the observed title (Thread id if unavailable); a suffix after " · " is limited to 20 characters plus an ellipsis without renaming the Thread.
--timeout-ms defaults to 1740000 (29 min). timedOut means the Thread had not reached a terminal state, which also covers a Harness that stopped without reporting it; watch again to keep waiting. unreadable means reads failed for 60 s, so the state is unknown.
state=watching means registered. state=alreadyTerminal means the Thread was not running and state=alreadyNeedsInput means it already has an unanswered Question: nothing was registered, nothing will be sent, and the response already includes pendingQuestions. After answering, watch again for the next Question or the end of the Turn.
A busy notified Thread is notified after its Turn ends (retried for up to 6 hours); notifications due together arrive as one message. THREAD_BUSY is never treated as delivered.
A watch is one-shot with no standalone unsubscribe command; an accepted thread cancel removes all watches on the watched Thread. Watching the same pair again while it is still watched returns that watch; once it has stopped, a new watch covers the next stop and any pending notification is still delivered. Watches are stored and resume after a Host Runtime restart; a notification whose delivery was in progress when the Runtime stopped is sent again, so a restart may repeat one. A Turn that was running when the Runtime restarted is reported as interrupted, because the restart ended its Harness process.`,
  "thread watches": `codexhost thread watches [--format json|compact|text]
List watches that have not been delivered: watching, pendingDelivery (waiting for the notified Thread), or undeliverable (with the reason). Delivered watches are removed.
Entries include taskName when known, threadStatus when readable, and watchedForMs since registration (including downtime). Text prints one watch per line.`,
  "thread list": `codexhost thread list [--cwd <path>] [--parent <thread> | --client <name>] [--ref <uri>] [--limit <n>] [--cursor <cursor>] [--sort created-asc|created-desc|updated-asc|updated-desc|recency-asc|recency-desc] [--format json|compact|text]
Find existing Threads by workspace, or use --parent to list a Thread's delegated children.
Workspace listing defaults to the caller process cwd. Default limit 25 (maximum 100), sorted created-desc.
--parent uses Delegation relationships. --client lists what an external client started without a parent Thread. --ref lists Threads carrying that reference, newest first, across workspaces. An external client lists all workspaces unless --cwd is given. A null nextCursor ends the list.
Compact output keeps task links, Harness, status, title, and workspace.`,
  "task add": `codexhost task add --title <title> (--task <text> | --task-file <path|->) [--cwd <path>] [--request-id <uuid>] [--start true]\nCapture an assignment from the calling Thread. Reuse the request UUID on retry. An explicit start requires an authorized project policy.`,
  "task update": `codexhost task update --id <task-id> --title <title> (--task <text> | --task-file <path|->)\nUpdate an open task previously captured from the calling Thread.`,
  "workflow list": `codexhost workflow list [--format json|compact|text]
List saved sequential workflow templates and recent/active workflow runs.`,
  "workflow run": `codexhost workflow run (--template <id> | --spec-file <path>) (--task <text> | --task-file <path|->) [--name <title>] [--cwd <path>] [--from-stage <n|stage-id>] [--parent-thread <thread>] [--format json|compact|text]
Start a Host-managed sequential multi-Agent workflow. Stages run strictly one at a time in order; each stage receives the previous stage's output and Git changes summary.
Pass --template <id> for a saved template, or --spec-file <json-file> for an inline stage pipeline.
Use --from-stage to skip earlier stages (e.g. start at stage 2 after planning in the current conversation).
Once started, end your Turn; the Host automatically advances stages, switches to configured fallback Agents on quota/availability errors, handles rework loops, and notifies the parent Thread on approval gates, pending questions, failure, or completion.`,
  "workflow status": `codexhost workflow status <run-id> [--format json|compact|text]
Read the live stage-by-stage status, active Harness (including fallbacks), rework rounds, and child Thread links of a workflow run.`,
  "workflow approve": `codexhost workflow approve <run-id> [--feedback <text>] [--format json|compact|text]
Approve a workflow paused at a manual gate so the Host starts the next stage.`,
  "workflow reject": `codexhost workflow reject <run-id> [--feedback <text>] [--to-stage <stage-id>] [--format json|compact|text]
Reject the current stage and loop the workflow back to its rework target stage (or --to-stage) with feedback.`,
  "workflow retry": `codexhost workflow retry <run-id> [--feedback <text>] [--to-stage <stage-id>] [--format json|compact|text]
Retry a failed, cancelled, or paused workflow from its current stage (or --to-stage).`,
  "workflow cancel": `codexhost workflow cancel <run-id> [--format json|compact|text]
Cancel an active workflow run and request cancellation of its currently running stage Thread.`,
  "source list": `codexhost source list
List configured issue sources. Tokens are never returned; hasToken reports whether one is stored.`,
  "source add": `codexhost source add --id <id> --repo <owner/repo> --token <token> [--labels <a,b>] [--limit <n>] [--harness <id>] [--permission-mode <id>] [--cwd <path>] [--assignee <login>]
Register a GitHub issue source. Reusing an id replaces that source. --labels keeps only issues carrying every listed label; --limit is 1-50 (default 20). --harness chooses the reviewing Harness (default codex).
--permission-mode asks the Harness for a catalog-approved non-dangerous mode; for Codex, read-only maps to the native read-only sandbox. --cwd is the workspace the review Thread reads; without it the Thread cannot inspect real code.
--assignee is the GitHub login used by source reconcile to detect reassignment.
The token is stored owner-only in sources.json and never printed by source list.`,
  "source remove": `codexhost source remove --id <id>
Remove a configured source. Import history and existing review Threads are kept.`,
  "source inbox": `codexhost source inbox
List imported issues with their review Thread, status and issue key. The key is used by source writeback.`,
  "source poll": `codexhost source poll [--id <id>]
Fetch open issues now, deduplicate against the inbox, and open a read-only review Thread for each new issue. Without --id, every configured source is polled. Returns counts and per-source failures.`,
  "source sync": `codexhost source sync [--key <owner/repo#n>]
Fetch new comments on reviewing issues and inject them into the matching review Thread. Without --key, every reviewing import is checked.`,
  "source reconcile": `codexhost source reconcile [--key <owner/repo#n>]
Stop reviewing Threads whose issues closed, or lost the source --assignee. Marks the import stopped and cancels the review Turn when possible.`,
  "source writeback": `codexhost source writeback --key <owner/repo#n> (--body <text> | --body-file <path|->)
Post an analysis as a comment on the issue that produced the review. Only imported issues can be written back. --body-file reads UTF-8 from a file or piped stdin for -, up to 256 KiB.
Returns the comment URL. Writeback is explicit: a review Thread never posts to GitHub on its own.`,
  "schedule list": `codexhost schedule list
List pending user-authored messages waiting for a set time or a known quota reset.`,
  "schedule send": `codexhost schedule send --thread <thread> (--message <text> | --message-file <path|->) --mode at|quota [--at <iso>] [--resets-at <iso>]
Hold a message on an existing Thread until --at (mode at) or until --resets-at (mode quota), then send it. Distinct from resume (fixed continuation after a failed Turn) and from Host schedules (new Thread). Never switches accounts.`,
  "schedule cancel": `codexhost schedule cancel --id <id>
Cancel a pending scheduled send.`,
  "quota advice": `codexhost quota advice (--label <name> --used <percent> --resets-at <iso> --window-minutes <n> | --windows-file <path|->) [--locale zh-CN|en] [--now <iso>]
Deterministic pace advice for one or more quota windows: wait-reset, slow-down, or use-more. Never suggests switching accounts or burning a reset card.`,
  "review notes": `codexhost review notes --thread <thread> (--note <path:line:text>... | --notes-file <path|->)
Send batched line-anchored review notes as one Turn. Prefer --notes-file with a JSON array of {path,line,note} for many notes.`,
  "review ci": `codexhost review ci --thread <thread> --check <name> [--summary <text>] [--url <url>] [--context <text> | --context-file <path|->)
Hand a CI failure back and ask the agent to propose a fix plan first, then wait for confirmation before editing.`,
  "waiting list": `codexhost waiting list
Summarize what is waiting on you: unanswered Questions, pending agent memories, source reviews stopped by reconcile, and queued scheduled sends.`,
  "resume list": `codexhost resume list
List scheduled Turns queued to resume after a usage limit, with their attempts and next check time.`,
  "resume cancel": `codexhost resume cancel <thread>
Drop a queued usage-limit resume, for a Thread the user continued or cancelled by hand.`,
  "agent list": `codexhost agent list
List configured named agents with their Harness, model, Thinking option, permission mode, workspace, role and whether memory is on.`,
  "agent add": `codexhost agent add --id <id> --name <name> --harness <id> [--description <text>] [--instructions <text> | --instructions-file <path|->] [--model <id>] [--thinking <option-id>] [--permission-mode <id>] [--cwd <path>] [--role worker|coordinator] [--memory true|false]
Create or replace a named agent: a reusable delegation preset with its own instructions and memory. Reusing an id replaces that agent; --id, --name and --harness are always required, and every other option left out keeps what the agent already has.
--id uses lowercase letters, digits and hyphens (at most 64 characters). --instructions is prepended to every task the agent is given; prefer --instructions-file <path> (UTF-8, up to 256 KiB) for multiline text.
--role coordinator injects coordinate-only instructions (no file edits; hand work to workers; permission prompts still reach the user). Default is worker.
--memory false keeps the stored entries but starts the agent without them and refuses new writes. Memory is on by default.
The profile is stored owner-only in agents.json in the Host data directory.`,
  "agent remove": `codexhost agent remove --id <id>
Remove a named agent together with its memory entries and Thread bindings. Threads it started keep running.`,
  "memory list": `codexhost memory list --agent <id>
List an agent's memory entries, oldest first, with id, scope, origin (user or agent), status (active or pending) and text.`,
  "memory save": `codexhost memory save --agent <id> (--text <text> | --text-file <path|->) [--scope everywhere|project] [--cwd <path>]
Save one memory entry for an agent. An entry is one line of at most 400 characters; text that looks like a key or token is refused.
--scope everywhere (default) applies in every workspace; --scope project applies only in --cwd's repository, and requires --cwd.
Saved from a Thread that was started as this agent, the entry is pending and is not given to the agent until memory accept. Saved with no calling Thread (the user), it is active at once. A Thread cannot write another agent's memory.
--text-file reads UTF-8 from a file, or piped stdin for -, up to 256 KiB.`,
  "memory accept": `codexhost memory accept --agent <id> --entry <entry-id>
Accept a pending memory entry so it is given to the agent from then on. Rejected when the scope is already full.`,
  "memory forget": `codexhost memory forget --agent <id> --entry <entry-id>
Delete one memory entry.`,
  "memory clear": `codexhost memory clear --agent <id>
Delete every memory entry of an agent, active and pending.`,
} as const;

export type DelegationCliCommand = keyof typeof COMMAND_HELP;

const COMMON_HELP = `Thread references accept a bare ID or codex://threads/<id>.
Options accept --name <value> or --name=<value>. --task, --task-name, --message, --text, and --instructions take the next argument verbatim, even when it is empty or starts with --.
--format json is the compatible full JSON output (default); --format compact returns concise JSON using task links instead of internal IDs.
--format text returns readable key/value lines with unescaped Thread bodies and at least the compact fields. It is not supported by client or events commands; unsupported commands return an explicit error. Errors remain JSON on stderr in every format.
Success is written to stdout; errors {"error":{"code":"...","message":"...","details":{...}}} go to stderr with exit code 1. Exit code 0 means the command succeeded, not that the delegated task succeeded.
read/wait are non-consuming. Native Codex callers need local Runtime access; RUNTIME_UNREACHABLE requires the Host-provided environment and a sandbox that permits that connection.
Native Codex shell commands also need the Host-provided CODEXHOST_* environment variables. If shell_environment_policy filters them, prefer inherit = "all" with ignore_default_excludes = true and a narrow include_only containing "CODEXHOST_RUNTIME_ENDPOINT" and "CODEXHOST_RUNTIME_TOKEN" plus the variables required by the platform and invoked tools. Avoid unconstrained inherit = "all", which forwards unrelated ambient variables.`;

const COMMAND_TAIL = `Thread references accept a bare ID or codex://threads/<id>.
Options accept --name <value> or --name=<value>. --task, --task-name, --message, --text, and --instructions take the next argument verbatim, even when it is empty or starts with --.
Output formats, errors and environment requirements: codexhost delegate --help.`;

export const DELEGATION_HELP = `usage:
  codexhost host info
  codexhost project list
  codexhost thread file <thread> --path <file>
  codexhost harness list
  codexhost harness inspect <harness>
  codexhost delegate start (--harness <id> | --agent <id>) (--task <text> | --task-file <path|->)
  codexhost thread handoff <thread> --harness <id> [--note <text> | --note-file <path|->]
  codexhost thread send <thread> (--message <text> | --message-file <path|->) [--interrupt] [--steer true|false] [--watch true]
  codexhost thread cancel <thread>
  codexhost thread read <thread>
  codexhost thread export <thread> (rarely needed)
  codexhost thread wait <thread>
  codexhost thread answer <thread> --interaction <id> --answers-file <file>
  codexhost thread watch <thread>
  codexhost thread watches
  codexhost thread list
  codexhost task add|update
  codexhost workflow list|run|status|approve|reject|retry|cancel
  codexhost source list|add|remove|inbox|poll|sync|reconcile|writeback
  codexhost schedule list|send|cancel
  codexhost quota advice
  codexhost review notes|ci
  codexhost waiting list
  codexhost resume list|cancel
  codexhost agent list|add|remove
  codexhost memory list|save|accept|forget|clear
  codexhost client add|list|set|remove
  codexhost events

Use <command> --help for its options. Use harness list to discover targets.
Outside a codexhost session, the CLI reads private cli-credentials.json from the local data directory automatically. The Host and its external listener must be running. No client add or token environment variable is needed; these calls share the local-cli identity. Explicit client credentials override discovery.
${COMMON_HELP}
`;

function hasHelpOption(arguments_: readonly string[]): boolean {
  for (let index = 0; index < arguments_.length; index += 1) {
    const argument = arguments_[index];
    if (argument === "--help" || argument === "-h") return true;
    if (argument && consumesNextArgument(argument, arguments_[index + 1])) index += 1;
  }
  return false;
}

export function delegationCliHelp(arguments_: readonly string[]): string | undefined {
  const [group, command, ...rest] = arguments_;
  if (!group || group === "--help" || group === "-h") return DELEGATION_HELP;
  if (group === "events" && hasHelpOption([command ?? "", ...rest]))
    return `${COMMAND_HELP.events}\n\n${COMMAND_TAIL}\n`;
  if (!command || command === "--help" || command === "-h" || command === "help") {
    if (group === "delegate") return DELEGATION_HELP;
    if (
      group === "host" ||
      group === "project" ||
      group === "harness" ||
      group === "thread" ||
      group === "workflow" ||
      group === "task" ||
      group === "source" ||
      group === "resume" ||
      group === "agent" ||
      group === "memory" ||
      group === "client"
    ) {
      const usages = Object.entries(COMMAND_HELP)
        .filter(([name]) => name.startsWith(`${group} `))
        .map(([, help]) => help.split("\n")[0]);
      return `${usages.join("\n")}\n\n${COMMAND_TAIL}\n`;
    }
  }
  if (hasHelpOption(rest)) {
    const name = `${group} ${command}`;
    if (Object.hasOwn(COMMAND_HELP, name)) {
      return `${COMMAND_HELP[name as DelegationCliCommand]}\n\n${COMMAND_TAIL}\n`;
    }
  }
  return undefined;
}
