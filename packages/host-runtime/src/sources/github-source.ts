const GITHUB_API = "https://api.github.com";
const PAGE_SIZE = 50;

/** One issue from a GitHub repository, reduced to what a review Thread needs. */
export interface GithubIssueItem {
  /** Stable import key: `owner/repo#number`. */
  key: string;
  number: number;
  title: string;
  body: string;
  url: string;
  labels: string[];
  author: string;
  createdAt: string;
  updatedAt: string;
}

export interface GithubSourceSettings {
  id: string;
  provider: "github";
  /** `owner/repo`. */
  repo: string;
  token: string;
  /** Only issues carrying every listed label are imported. */
  labels?: string[];
  /** Newest open issues to consider per poll. */
  limit?: number;
  /** Harness that reviews an imported issue. */
  harnessId?: string;
  /** Optional catalog permission mode that keeps the review Thread read-only. */
  permissionModeId?: string;
  /** Workspace the review Thread reads; required to review real code. */
  cwd?: string;
  /**
   * Optional GitHub login used for reassignment checks. When set, reconcile stops
   * a reviewing Thread once this login is no longer among the issue assignees.
   */
  assignee?: string;
}

/** Live issue facts used to decide whether a review should keep running. */
export interface GithubIssueFacts {
  key: string;
  number: number;
  state: "open" | "closed";
  title: string;
  url: string;
  assignees: string[];
  updatedAt: string;
}

export interface GithubIssueComment {
  id: number;
  author: string;
  body: string;
  url: string;
  createdAt: string;
}

export interface GithubRequestOptions {
  fetchImpl?: typeof fetch;
  baseUrl?: string;
}

function issueKey(repo: string, number: number): string {
  return `${repo}#${String(number)}`;
}

function labelNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const names: string[] = [];
  for (const label of value) {
    if (typeof label === "string") names.push(label);
    else if (label && typeof label === "object") {
      const name = (label as { name?: unknown }).name;
      if (typeof name === "string") names.push(name);
    }
  }
  return names;
}

function stringField(value: Record<string, unknown>, field: string): string {
  const candidate = value[field];
  return typeof candidate === "string" ? candidate : "";
}

/**
 * Reads the newest open issues. Pull requests are returned by the issues endpoint but are not
 * issues, so they are dropped here rather than downstream.
 */
export async function listOpenGithubIssues(
  settings: GithubSourceSettings,
  options: GithubRequestOptions & { since?: string } = {},
): Promise<GithubIssueItem[]> {
  const limit = Math.min(Math.max(settings.limit ?? 20, 1), PAGE_SIZE);
  const query = new URLSearchParams({
    state: "open",
    sort: "created",
    direction: "desc",
    per_page: String(limit),
  });
  if (options.since) query.set("since", options.since);
  const payload = await githubRequest(
    settings,
    `/repos/${settings.repo}/issues?${query.toString()}`,
    {},
    options,
  );
  if (!Array.isArray(payload)) {
    throw new Error(`GitHub returned no issue list for ${settings.repo}`);
  }
  const issues: GithubIssueItem[] = [];
  for (const entry of payload) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    if (record.pull_request) continue;
    const number = record.number;
    if (typeof number !== "number" || !Number.isInteger(number)) continue;
    const labels = labelNames(record.labels);
    if (settings.labels?.length && !settings.labels.every((label) => labels.includes(label))) {
      continue;
    }
    issues.push({
      key: issueKey(settings.repo, number),
      number,
      title: stringField(record, "title"),
      body: stringField(record, "body"),
      url: stringField(record, "html_url"),
      labels,
      author: (() => {
        const user = record.user;
        return user && typeof user === "object"
          ? stringField(user as Record<string, unknown>, "login")
          : "";
      })(),
      createdAt: stringField(record, "created_at"),
      updatedAt: stringField(record, "updated_at"),
    });
  }
  return issues;
}

/** Posts one comment on an issue; returns its URL so the caller can report where it landed. */
export async function commentOnGithubIssue(
  settings: GithubSourceSettings,
  number: number,
  body: string,
  options: GithubRequestOptions = {},
): Promise<string> {
  const payload = await githubRequest(
    settings,
    `/repos/${settings.repo}/issues/${String(number)}/comments`,
    { method: "POST", body: JSON.stringify({ body }) },
    options,
  );
  if (!payload || typeof payload !== "object") return "";
  const url = (payload as Record<string, unknown>).html_url;
  return typeof url === "string" ? url : "";
}

/** Reads one issue's state and assignees for reconcile checks. */
export async function readGithubIssue(
  settings: GithubSourceSettings,
  number: number,
  options: GithubRequestOptions = {},
): Promise<GithubIssueFacts> {
  const payload = await githubRequest(
    settings,
    `/repos/${settings.repo}/issues/${String(number)}`,
    {},
    options,
  );
  if (!payload || typeof payload !== "object") {
    throw new Error(`GitHub returned no issue ${settings.repo}#${String(number)}`);
  }
  const record = payload as Record<string, unknown>;
  const state = stringField(record, "state") === "closed" ? "closed" : "open";
  const assignees: string[] = [];
  if (Array.isArray(record.assignees)) {
    for (const entry of record.assignees) {
      if (!entry || typeof entry !== "object") continue;
      const login = stringField(entry as Record<string, unknown>, "login");
      if (login) assignees.push(login);
    }
  }
  return {
    key: issueKey(settings.repo, number),
    number,
    state,
    title: stringField(record, "title"),
    url: stringField(record, "html_url"),
    assignees,
    updatedAt: stringField(record, "updated_at"),
  };
}

/**
 * Lists issue comments newest-last. `sinceId` skips comments already delivered to
 * the review Thread so a sync only injects what is new.
 */
export async function listGithubIssueComments(
  settings: GithubSourceSettings,
  number: number,
  options: GithubRequestOptions & { sinceId?: number } = {},
): Promise<GithubIssueComment[]> {
  const query = new URLSearchParams({ per_page: "50", sort: "created", direction: "asc" });
  const payload = await githubRequest(
    settings,
    `/repos/${settings.repo}/issues/${String(number)}/comments?${query.toString()}`,
    {},
    options,
  );
  if (!Array.isArray(payload)) {
    throw new Error(`GitHub returned no comments for ${settings.repo}#${String(number)}`);
  }
  const comments: GithubIssueComment[] = [];
  for (const entry of payload) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const id = record.id;
    if (typeof id !== "number" || !Number.isInteger(id)) continue;
    if (options.sinceId !== undefined && id <= options.sinceId) continue;
    const user = record.user;
    comments.push({
      id,
      author:
        user && typeof user === "object"
          ? stringField(user as Record<string, unknown>, "login")
          : "",
      body: stringField(record, "body"),
      url: stringField(record, "html_url"),
      createdAt: stringField(record, "created_at"),
    });
  }
  return comments;
}

async function githubRequest(
  settings: GithubSourceSettings,
  path: string,
  init: { method?: string; body?: string },
  options: GithubRequestOptions,
): Promise<unknown> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchImpl(`${options.baseUrl ?? GITHUB_API}${path}`, {
    method: init.method ?? "GET",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${settings.token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
    },
    ...(init.body ? { body: init.body } : {}),
  });
  if (!response.ok) {
    // The token is deliberately absent from the message; only the status and route are reported.
    throw new Error(
      `GitHub request failed for ${settings.repo} (${String(response.status)} ${response.statusText})`,
    );
  }
  return await response.json();
}
