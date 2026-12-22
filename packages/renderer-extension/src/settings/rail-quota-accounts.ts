import type { RailQuotaAccountRow } from "./rail-quota-store.js";

/** One signed-in account from a Harness directory, used only to match quota rows. */
export interface RailDirectoryAccount {
  readonly id?: string;
  readonly label: string;
  readonly detail?: string;
  readonly current?: boolean;
}

function normalizeAccountIdentity(value: string | null | undefined): string {
  return value?.trim().toLocaleLowerCase() ?? "";
}

function looksLikeEmail(value: string | null | undefined): boolean {
  const trimmed = value?.trim() ?? "";
  return trimmed.includes("@") && !trimmed.includes(" ");
}

function accountIdentityKeys(account: RailQuotaAccountRow): string[] {
  return [account.directoryAccountId, account.email, account.label]
    .map(normalizeAccountIdentity)
    .filter((key) => key !== "");
}

function emailsConflict(row: RailQuotaAccountRow, directoryAccount: RailDirectoryAccount): boolean {
  const snapshotEmail = normalizeAccountIdentity(row.email);
  const directoryLabel = normalizeAccountIdentity(directoryAccount.label);
  return (
    looksLikeEmail(snapshotEmail) &&
    looksLikeEmail(directoryLabel) &&
    snapshotEmail !== directoryLabel
  );
}

export function rowMatchesAccount(account: RailQuotaAccountRow, identity: string): boolean {
  const key = normalizeAccountIdentity(identity);
  return key !== "" && accountIdentityKeys(account).includes(key);
}

export function rowMatchesDirectoryAccount(
  account: RailQuotaAccountRow,
  directoryAccount: RailDirectoryAccount,
): boolean {
  const directoryId = normalizeAccountIdentity(directoryAccount.id);
  const rowDirectoryId = normalizeAccountIdentity(account.directoryAccountId);
  if (directoryId !== "" && rowDirectoryId !== "" && directoryId === rowDirectoryId) {
    return true;
  }
  const keys = accountIdentityKeys(account);
  const label = normalizeAccountIdentity(directoryAccount.label);
  const detail = normalizeAccountIdentity(directoryAccount.detail);
  return keys.some(
    (key) =>
      key === label ||
      (detail !== "" && (key === detail || (key.length >= 3 && detail.includes(key)))),
  );
}

function rowsShareDirectorySlot(
  left: RailQuotaAccountRow,
  right: RailQuotaAccountRow,
  directory: readonly RailDirectoryAccount[],
): boolean {
  if (directory.length === 1) return true;
  return directory.some(
    (entry) => rowMatchesDirectoryAccount(left, entry) && rowMatchesDirectoryAccount(right, entry),
  );
}

function rowsShareIdentity(left: RailQuotaAccountRow, right: RailQuotaAccountRow): boolean {
  const rightKeys = new Set(accountIdentityKeys(right));
  return accountIdentityKeys(left).some((key) => rightKeys.has(key));
}

/**
 * Pair quota rows with directory accounts: identity first, then leftover rows
 * occupy leftover slots (current account first) unless the emails conflict.
 */
function pairQuotaRowsWithDirectory(
  rows: readonly RailQuotaAccountRow[],
  directory: readonly RailDirectoryAccount[],
): {
  readonly claimed: readonly boolean[];
  readonly assignedRows: ReadonlySet<RailQuotaAccountRow>;
} {
  const claimed = directory.map(() => false);
  const assignedRows = new Set<RailQuotaAccountRow>();
  const leftoverRows: RailQuotaAccountRow[] = [];
  for (const row of rows) {
    const index = directory.findIndex(
      (entry, slot) => !claimed[slot] && rowMatchesDirectoryAccount(row, entry),
    );
    if (index >= 0) {
      claimed[index] = true;
      assignedRows.add(row);
    } else leftoverRows.push(row);
  }
  const leftoverSlots = directory
    .map((entry, slot) => ({ entry, slot }))
    .filter(({ slot }) => !claimed[slot])
    .sort(
      (left, right) => Number(Boolean(right.entry.current)) - Number(Boolean(left.entry.current)),
    );
  for (const row of leftoverRows) {
    const slot = leftoverSlots.find(
      ({ entry, slot: index }) => !claimed[index] && !emailsConflict(row, entry),
    );
    if (!slot) continue;
    claimed[slot.slot] = true;
    assignedRows.add(row);
  }
  return { claimed, assignedRows };
}

/**
 * A refresh that only returns the current account must not drop the other
 * directory accounts' last quota. A multi-account result replaces the previous
 * rows, so a failed account cannot keep another account's copied quota.
 * Without a directory, replace the snapshot.
 */
export function mergeRailQuotaRows(
  previous: readonly RailQuotaAccountRow[],
  incoming: readonly RailQuotaAccountRow[],
  directory: readonly RailDirectoryAccount[] | undefined,
): readonly RailQuotaAccountRow[] {
  if (!directory || directory.length === 0 || incoming.length !== 1) return incoming;
  const assignedRows = pairQuotaRowsWithDirectory(previous, directory).assignedRows;
  const kept = previous.filter((row) => {
    const listed = assignedRows.has(row);
    const replaced = incoming.some(
      (next) => rowsShareIdentity(row, next) || rowsShareDirectorySlot(row, next, directory),
    );
    return listed && !replaced;
  });
  return [...incoming, ...kept];
}

/** Signed-in directory accounts that do not yet have a quota row. */
export function uncoveredDirectoryAccounts(
  rows: readonly RailQuotaAccountRow[],
  directory: readonly RailDirectoryAccount[],
): readonly RailDirectoryAccount[] {
  const { claimed } = pairQuotaRowsWithDirectory(rows, directory);
  return directory.filter((_, index) => !claimed[index]);
}
