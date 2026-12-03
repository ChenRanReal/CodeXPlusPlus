export { TraeAdapter, type TraeAdapterOptions } from "./adapter.js";
export {
  adoptedTraeHome,
  readTraeIdentity,
  traeDataDirectory,
  TraeAccountStore,
} from "./accounts.js";
export {
  TRAE_COMMAND_ENV,
  TRAE_PERSONAL_LOGIN_ARGUMENTS,
  traeAcpArguments,
  traeCliCompatible,
  traePersonalLoginCommand,
} from "./command.js";
export { createHarnessAdapter } from "./plugin.js";
