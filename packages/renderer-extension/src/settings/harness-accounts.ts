import type {
  HarnessAccountInspectParams,
  HarnessAccountInspectResult,
  HarnessAccountListParams,
  HarnessAccountListResult,
  HarnessAccountSourceListResult,
} from "@codexhost/shared-contracts";

export interface RendererHarnessAccountClient {
  listHarnessAccountSources?(): Promise<HarnessAccountSourceListResult>;
  inspectHarnessAccount?(input: HarnessAccountInspectParams): Promise<HarnessAccountInspectResult>;
  /** Compatibility fallback for Hosts that predate progressive account inspection. */
  listHarnessAccounts?(input?: HarnessAccountListParams): Promise<HarnessAccountListResult>;
}

type HarnessAccount = HarnessAccountListResult["accounts"][number];
type SharedUpdateListener = (result: HarnessAccountInspectResult, sourceToken: object) => void;

interface SharedClientChannel {
  readonly latestByHarness: Map<string, HarnessAccountInspectResult>;
  readonly listeners: Set<SharedUpdateListener>;
}

const sharedChannelsByClient = new WeakMap<RendererHarnessAccountClient, SharedClientChannel>();

function sharedChannelFor(client: RendererHarnessAccountClient): SharedClientChannel {
  let channel = sharedChannelsByClient.get(client);
  if (!channel) {
    channel = { latestByHarness: new Map(), listeners: new Set() };
    sharedChannelsByClient.set(client, channel);
  }
  return channel;
}

function accountKey(account: HarnessAccount): string {
  return [
    account.harnessId,
    account.directoryAccountId ?? "",
    account.email ?? "",
    account.label ?? "",
    account.plan ?? "",
  ].join("\0");
}

function sortedAccounts(accounts: Iterable<HarnessAccount>): HarnessAccount[] {
  return [...accounts].sort((a, b) => {
    if (a.harnessId === "antigravity") return b.harnessId === "antigravity" ? 0 : 1;
    if (b.harnessId === "antigravity") return -1;
    return (
      a.harnessId.localeCompare(b.harnessId) ||
      (a.label ?? "").localeCompare(b.label ?? "") ||
      (a.email ?? "").localeCompare(b.email ?? "")
    );
  });
}

function rowsFromInspectResult(result: HarnessAccountInspectResult): HarnessAccount[] {
  const reported = result.accounts ?? (result.account ? [result.account] : []);
  return reported.map((account) => ({
    ...account,
    harnessId: result.harnessId,
    harnessName: result.harnessName,
  }));
}

function replaceHarnessRows(
  byAccount: Map<string, HarnessAccount>,
  harnessId: string,
  rows: readonly HarnessAccount[],
): void {
  for (const key of [...byAccount.keys()]) {
    if (byAccount.get(key)?.harnessId === harnessId) byAccount.delete(key);
  }
  for (const row of rows) {
    byAccount.set(accountKey(row), row);
  }
}

const EXTERNAL_SOURCE_TOKEN = {};

/** Broadcast an inspected Harness account snapshot to other views sharing the same client. */
export function publishHarnessAccountResult(
  client: RendererHarnessAccountClient | null | undefined,
  result: HarnessAccountInspectResult,
  sourceToken: object = EXTERNAL_SOURCE_TOKEN,
): void {
  if (!client) return;
  const rows = rowsFromInspectResult(result);
  if (rows.length === 0) return;
  const channel = sharedChannelFor(client);
  channel.latestByHarness.set(result.harnessId, result);
  for (const listener of [...channel.listeners]) {
    try {
      listener(result, sourceToken);
    } catch {
      /* One listener failing must not break other views. */
    }
  }
}

/** Subscribe to per-Harness account snapshots published on a client without triggering a refresh. */
export function subscribeHarnessAccountResults(
  client: RendererHarnessAccountClient | null | undefined,
  onResult: (result: HarnessAccountInspectResult) => void,
): () => void {
  if (!client) return () => undefined;
  const channel = sharedChannelFor(client);
  const listener: SharedUpdateListener = (result) => onResult(result);
  channel.listeners.add(listener);
  for (const cached of channel.latestByHarness.values()) {
    try {
      onResult(cached);
    } catch {
      /* Ignore replay errors. */
    }
  }
  return () => {
    channel.listeners.delete(listener);
  };
}

/** Read-only telemetry, deliberately separate from Codex Account IDs and mutations. */
export function createHarnessAccounts(
  signal: AbortSignal,
  getClient: () => RendererHarnessAccountClient | null,
  onChange: () => void,
) {
  const instanceToken = {};
  let accounts: HarnessAccount[] = [];
  let refreshing = false;
  let refreshRequested = false;
  let forceRequested = false;
  let subscribedClient: RendererHarnessAccountClient | null = null;
  let unsubscribeChannel: (() => void) | null = null;

  const mergePublishedResult = (result: HarnessAccountInspectResult): void => {
    if (signal.aborted) return;
    const rows = rowsFromInspectResult(result);
    if (rows.length === 0) return;
    const byAccount = new Map(accounts.map((account) => [accountKey(account), account]));
    replaceHarnessRows(byAccount, result.harnessId, rows);
    accounts = sortedAccounts(byAccount.values());
    onChange();
  };

  const subscribeToClient = (client: RendererHarnessAccountClient | null): void => {
    if (!client || client === subscribedClient || signal.aborted) return;
    unsubscribeChannel?.();
    subscribedClient = client;
    const channel = sharedChannelFor(client);
    const listener: SharedUpdateListener = (result, sourceToken) => {
      if (sourceToken === instanceToken) return;
      mergePublishedResult(result);
    };
    channel.listeners.add(listener);
    unsubscribeChannel = () => {
      channel.listeners.delete(listener);
    };
    if (accounts.length === 0 && channel.latestByHarness.size > 0) {
      const byAccount = new Map<string, HarnessAccount>();
      for (const result of channel.latestByHarness.values()) {
        replaceHarnessRows(byAccount, result.harnessId, rowsFromInspectResult(result));
      }
      accounts = sortedAccounts(byAccount.values());
    }
  };

  signal.addEventListener(
    "abort",
    () => {
      unsubscribeChannel?.();
      unsubscribeChannel = null;
      subscribedClient = null;
    },
    { once: true },
  );

  const loadProgressively = async (
    rawClient: RendererHarnessAccountClient,
    client: Required<
      Pick<RendererHarnessAccountClient, "listHarnessAccountSources" | "inspectHarnessAccount">
    >,
    force: boolean,
  ): Promise<boolean> => {
    let sources: HarnessAccountSourceListResult;
    try {
      sources = await client.listHarnessAccountSources();
    } catch {
      return false;
    }
    if (signal.aborted) return true;
    const byAccount = new Map(accounts.map((account) => [accountKey(account), account]));
    const orderedSources = [...sources.sources].sort((left, right) => {
      if (left.harnessId === "antigravity") return right.harnessId === "antigravity" ? 0 : 1;
      if (right.harnessId === "antigravity") return -1;
      return left.harnessId.localeCompare(right.harnessId);
    });
    await Promise.all(
      orderedSources.map(async (source) => {
        try {
          const result = await client.inspectHarnessAccount({
            harnessId: source.harnessId,
            ...(force ? { refresh: true } : {}),
          });
          if (signal.aborted || result.harnessId !== source.harnessId) return;
          const rows = rowsFromInspectResult(result);
          replaceHarnessRows(byAccount, result.harnessId, rows);
          if (rows.length > 0) {
            publishHarnessAccountResult(rawClient, result, instanceToken);
          }
        } catch {
          if (!signal.aborted) {
            replaceHarnessRows(byAccount, source.harnessId, []);
          }
        }
        if (!signal.aborted) {
          accounts = sortedAccounts(byAccount.values());
          onChange();
        }
      }),
    );
    return true;
  };

  const state = {
    get accounts(): readonly HarnessAccount[] {
      return accounts;
    },
    get refreshing() {
      return refreshing;
    },
    async refresh(force = false): Promise<void> {
      if (signal.aborted) return;
      const client = getClient();
      if (!client) return;
      if (refreshing) {
        if (force) {
          refreshRequested = true;
          forceRequested = true;
        }
        return;
      }
      subscribeToClient(client);
      refreshing = true;
      accounts = [];
      onChange();
      try {
        const progressive =
          client.listHarnessAccountSources && client.inspectHarnessAccount
            ? await loadProgressively(
                client,
                {
                  listHarnessAccountSources: client.listHarnessAccountSources.bind(client),
                  inspectHarnessAccount: client.inspectHarnessAccount.bind(client),
                },
                force,
              )
            : false;
        if (progressive || signal.aborted) return;
        if (!client.listHarnessAccounts) return;
        const result = await client.listHarnessAccounts(force ? { refresh: true } : {});
        if (!signal.aborted) accounts = sortedAccounts(result.accounts);
      } catch {
        // Do not keep stale identities after authentication changes or a failed query.
        if (!signal.aborted) accounts = [];
      } finally {
        refreshing = false;
        if (!signal.aborted && refreshRequested) {
          const nextForce = forceRequested;
          refreshRequested = false;
          forceRequested = false;
          void state.refresh(nextForce);
        } else if (!signal.aborted) {
          onChange();
        }
      }
    },
  };
  return state;
}
