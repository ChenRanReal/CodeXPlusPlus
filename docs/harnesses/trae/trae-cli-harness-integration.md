# TRAE CLI Harness

TRAE CLI runs as a preinstalled built-in Harness through `traecli acp serve`. The adapter is
`packages/adapters/trae-cli` and is registered in `scripts/release/harness-plugins.json`.
Host Runtime loads it through the public plugin contract. Sessions use the CLI's own
login and model catalog.

Each TRAE CLI account owns an isolated `TRAE_HOME` directory managed by `TraeAccountStore`
(`packages/adapters/trae-cli/src/accounts.ts`). The existing `~/.trae` login is adopted in place
as the initial account and is never deleted when removed from the account list. Additional
accounts live under `<dataDir>/trae-cli-accounts/homes/<id>`. Switching the active account in
Settings → Accounts updates the `TRAE_HOME` passed to newly inspected or opened ACP sessions.

## Sign-in

`traecli login` opens the enterprise SSO page. A personal account uses the
CLI's own switch, which is hidden until that process enables it:

```text
traecli --enable personal_user_login login --personal
```

The command is shown on the connection page and in the inspection error when
`traecli login status` is not signed in. codexhost does not store the token
and does not exchange it. Later ACP processes use the same `TRAE_HOME`.

TRAE CLI 1.0 has no ACP server. Inspection requires 0.217.0 or later.

## Remaining credits

Settings → Accounts shows the selected TRAE CN personal account's remaining points. The Adapter
uses the existing browser-login access token in the selected `TRAE_HOME` to read the TRAE CN
entitlement summary. Credentials stay in the native profile and the query is independent of ACP
Sessions and model Turns. An explicit zero is displayed as zero.

The card shows the earliest confirmed expiration and expands to list later dates. Each amount
is the remaining balance of the active general-credit packs with that expiration. The Adapter
checks those pack balances against the account total before showing dates. For other login modes
or when the summary cannot be used, the Adapter reads the `trae_personal` balance from the local
TRAE app-server's `account/rateLimits/read` response. If the card has no confirmed expiry dates,
it links to the [official usage page](https://www.trae.cn/dashboard#usage). The left navigation
quota popover shows the amount and time of the next unexpired batch alongside the balance.

## Daily check-in

Enable **Daily check-in** on a TRAE CN personal account in **Settings → Accounts**. The
Host starts checking that profile from 08:00 China time while the Host is running.
If the Host starts later that day, it can still run that day's check-in. When a scheduled
check-in confirms the account is checked in today (claimed or already signed), the Host
posts a local OS notification. The setting is
off by default and belongs to the selected row, even when a different profile becomes current.

The Adapter reuses the existing personal CLI login and checks today's activity before a claim.
The claim sends the device id the Trae CN desktop client registered on this machine: the
numeric suffix of the `iCubeAuthInfo://icube-dc:` key in that client's local storage. A
device id created only by CLI login is rejected. The client can stay closed once that id
is present.
When TRAE responds that the service is busy, it can retry up to twice that day, after at
least one hour and then two hours. It also honors any longer `Retry-After` interval.
A short reason from TRAE, such as the activity being crowded, is shown on the account card
and in the left quota popover. A status
read that fails before a claim uses the same two retries; until they are exhausted, the account
card says the Host will try again. Each retry reads the activity status before claiming, and
the ledger prevents duplicate attempts across Host restarts. Rejected or unconfirmed claims
require a status read for confirmation.
Automatic check-in runs while the Host is running,
without launching a CLI or opening a model session. **Check in now** on the account card and
in the left quota popover claims immediately, and does not send another claim after today's
check-in is already recorded. The popover also shows today's check-in status.

### Localization

The Desktop account card uses the existing English and Simplified Chinese settings messages.
It follows the selected settings language, defaults to English when no supported locale
matches, and formats points and expiration times using that locale and the client's time zone.

## Session

Each session starts `traecli acp serve` with a process-local trust override for
its working directory, so an untrusted folder does not force every command
into the read-only sandbox. The client advertises form elicitation. Permission
requests keep TRAE's three choices: allow once, allow commands with the same
prefix, and reject. Questions come from `elicitation/create`; the extra Other
field is not shown. Approving a plan (`switch_mode`) also sets the session mode
back to `default`.

Unattended full access selects native `bypass_permissions`. A successful
`setSessionConfigOption` keeps the session open even when the response does not
echo the new model or mode; an empty initial catalog is not a create failure.
The catalog reports the Model TRAE currently serves (the `model` select value,
or `models.currentModelId`) as `defaultModel`, because Desktop requires one
namable default for a draft and a stored per-Harness preference is not
guaranteed to exist. Without it a draft shows `External Harness did not report
its default Model` for both the Model and permission chips.
The CLI rejecting the call still fails the open. Fork, rollback, and Thinking selection are refused:
the recorded ACP surface advertises `session/fork`, but that call is not
verified, and the session config has no Thinking selector. Steering is
advertised on initialize and is still refused, so the Host cancels the turn
and sends the text as the next one.

## Verification

Recorded against TRAE CLI 0.217.0 ACP fixtures and checked locally against
`traecli` 0.218.0 help: `--personal` appears only after
`--enable personal_user_login`.
