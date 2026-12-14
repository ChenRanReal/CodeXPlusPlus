import { inspectRendererContracts } from "./contract-audit.js";

window.__codexplusContractAuditV1 = Object.freeze({
  inspect: () => inspectRendererContracts(window),
});
