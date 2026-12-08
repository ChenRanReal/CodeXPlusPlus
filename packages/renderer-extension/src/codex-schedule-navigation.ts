import { committedReactAncestors } from "@codexhost/desktop-control/renderer-bindings";
import { loadCodexNativeServices } from "./codex-native-services.js";

interface NativeNavigationBus {
  dispatchHostMessage(message: { type: "navigate-to-route"; path: string }): void;
}

/** A live route bus has `dispatchHostMessage` and a `navigate-to-route` listener.
 * Listeners live in a Map, or in a plain object whose value is a non-empty Set.
 * An unused duplicate singleton has no listener for that message, so it is not selected. */
function hasRouteListener(handlers: unknown): boolean {
  if (handlers instanceof Map) return handlers.has("navigate-to-route");
  if (typeof handlers !== "object" || handlers === null || Array.isArray(handlers)) return false;
  const prototype = Object.getPrototypeOf(handlers);
  if (prototype !== null && prototype !== Object.prototype) return false;
  const listeners = (handlers as Record<string, unknown>)["navigate-to-route"];
  return listeners instanceof Set && listeners.size > 0;
}

function isNavigationBus(value: unknown): value is NativeNavigationBus {
  if (typeof value !== "object" || value === null) return false;
  const bus = value as { handlers?: unknown; dispatchHostMessage?: unknown };
  return typeof bus.dispatchHostMessage === "function" && hasRouteListener(bus.handlers);
}

/** Opens a local Thread through the same native route as the Desktop sidebar. */
export async function openCodexThread(
  threadId: string,
  signal: AbortSignal,
  ownerWindow: Window = window,
  importModule?: (url: string) => Promise<Record<string, unknown>>,
): Promise<void> {
  signal.throwIfAborted();
  const bus = await loadCodexNativeServices(ownerWindow, isNavigationBus, importModule);
  signal.throwIfAborted();
  if (!bus) throw new Error("Codex navigation is unavailable");
  bus.dispatchHostMessage({
    type: "navigate-to-route",
    path: `/local/${encodeURIComponent(threadId)}`,
  });
}

function hasArrived(ownerWindow: Window): boolean {
  const paths = ["/automations", "/scheduled"];
  const pages = ownerWindow.document.querySelectorAll('[data-app-shell-active-page="true"]');
  // Desktop's tab router keeps window.location at /index.html. Only the active
  // page's committed LocationContext acknowledges navigation, not a retained tab.
  if (pages.length > 0) {
    const page = pages[0];
    if (pages.length !== 1 || !page) return false;
    const fiberKey = Object.keys(page).find((key) => key.startsWith("__reactFiber$"));
    if (!fiberKey) return false;
    for (const ancestor of committedReactAncestors(Reflect.get(page, fiberKey))) {
      const props = ancestor.memoizedProps as {
        value?: { navigationType?: unknown; location?: { pathname?: unknown } };
      } | null;
      const value = props?.value;
      if (
        value?.navigationType === "POP" ||
        value?.navigationType === "PUSH" ||
        value?.navigationType === "REPLACE"
      ) {
        return (
          typeof value.location?.pathname === "string" && paths.includes(value.location.pathname)
        );
      }
    }
    return false;
  }
  return paths.includes(ownerWindow.location.pathname);
}

/** Desktop 26.1023 redirects /automations to /scheduled when its new task UI is enabled. */
export async function openCodexSchedules(
  signal: AbortSignal,
  ownerWindow: Window = window,
): Promise<void> {
  signal.throwIfAborted();
  const bus = await loadCodexNativeServices(ownerWindow, isNavigationBus);
  signal.throwIfAborted();
  if (!bus) throw new Error("Codex navigation is unavailable");

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (error?: unknown): void => {
      if (settled) return;
      settled = true;
      ownerWindow.clearInterval(poll);
      ownerWindow.clearTimeout(timeout);
      signal.removeEventListener("abort", onAbort);
      if (error) reject(error);
      else resolve();
    };
    const arrived = () => hasArrived(ownerWindow);
    // Native navigation may dismiss settings and abort its page scope first.
    const onAbort = () => finish(arrived() ? undefined : signal.reason);
    const poll = ownerWindow.setInterval(() => {
      if (arrived()) finish();
    }, 25);
    const timeout = ownerWindow.setTimeout(
      () => finish(new Error("Codex did not open the requested page")),
      5_000,
    );
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      bus.dispatchHostMessage({ type: "navigate-to-route", path: "/automations" });
      if (arrived()) finish();
    } catch (error) {
      finish(error);
    }
  });
}
