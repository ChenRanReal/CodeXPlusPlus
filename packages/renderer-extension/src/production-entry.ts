import "./renderer-schema-config.js";
import { installRendererBinding } from "./install-renderer-binding.js";
import { installRendererRpcSteering } from "./renderer-rpc-steering.js";
import { installDesktopExtensionHost } from "./desktop-extension-host.js";

if (window.top === window) installDesktopExtensionHost();

Object.defineProperty(window, "__codexplusInstallRpcSteeringV1", {
  configurable: true,
  value(controller: unknown) {
    const state = window as unknown as Record<string, unknown>;
    if (state.__codexplusRpcSteeringV1)
      return window.__codexplusRpcSteeringV1?.controller === controller;
    const routing = window.__codexplusHostRoutingV1;
    if (!routing) return false;
    const cleanup = installRendererRpcSteering(controller);
    if (!cleanup) return false;
    const originalDispose = routing.dispose;
    const dispose = () => {
      cleanup();
      delete state.__codexplusRpcSteeringV1;
      window.dispatchEvent(new CustomEvent("codexplus:draft-prewarm-policy-changed"));
      if (routing.dispose === dispose) routing.dispose = originalDispose;
      originalDispose.call(routing);
    };
    routing.dispose = dispose;
    state.__codexplusRpcSteeringV1 = {
      controller,
      // A later native Remote Control install replaces this method; the Controller
      // compares it on every tick and releases a displaced wrapper to reinstall.
      forHost: (controller as { forHost: unknown }).forHost,
      release() {
        cleanup();
        delete state.__codexplusRpcSteeringV1;
        window.dispatchEvent(new CustomEvent("codexplus:draft-prewarm-policy-changed"));
      },
    };
    window.dispatchEvent(new CustomEvent("codexplus:draft-prewarm-policy-changed"));
    return true;
  },
});

const install = (): void => {
  installRendererBinding();
};

if (document.documentElement && document.body) {
  install();
} else {
  window.addEventListener("DOMContentLoaded", install, { once: true });
}
