import { DailyCheckinScheduler } from "@codexhost/harness-adapter/daily-checkin";

import { readTraePersonalSession } from "./account-auth.js";
import { checkinTraeAccount, traeAccountCheckedIn } from "./account-checkin.js";

interface TraeCheckinAccount {
  readonly id: string;
  readonly home: string;
}

/** Bind TRAE's local profiles and activity API to the daily scheduler. */
export class TraeDailyCheckin extends DailyCheckinScheduler<TraeCheckinAccount> {
  constructor(
    root: string,
    accounts: () => readonly TraeCheckinAccount[],
    checkin = checkinTraeAccount,
    now = Date.now,
    checkedIn = traeAccountCheckedIn,
  ) {
    super({
      root,
      accounts,
      accountKey: (account) => account.home,
      identity: async (account) => (await readTraePersonalSession(account.home))?.userId,
      checkin: (account, signal, mayClaim) => checkin(account.home, signal, mayClaim),
      checkedIn: (account, userId, signal) => checkedIn(account.home, userId, signal),
      now,
    });
  }
}
