const LEGACY_NAVIGATION_RAIL_SELECTOR = "nav[data-app-navigation-rail]";
const SIDEBAR_DESTINATION_SELECTOR = "[data-sidebar-destination]";
const SIDEBAR_NAV_LIST_SELECTOR = "[data-sidebar-nav-list]";

export type NavigationHostLayout = "rail" | "sidebar";

export interface NavigationHost {
  readonly element: HTMLElement;
  readonly layout: NavigationHostLayout;
}

function isVisible(element: Element): boolean {
  if (typeof element.getBoundingClientRect !== "function") return true;
  const bounds = element.getBoundingClientRect();
  return bounds.width > 0 && bounds.height > 0;
}

/**
 * The narrow icon rail is the host when Desktop still renders it. After that
 * rail is removed, the same destinations live in the wide sidebar nav.
 */
export function findNavigationHost(ownerDocument: Document): NavigationHost | null {
  if (typeof ownerDocument.querySelectorAll !== "function") return null;
  const legacy = [
    ...ownerDocument.querySelectorAll<HTMLElement>(LEGACY_NAVIGATION_RAIL_SELECTOR),
  ].find(isVisible);
  if (legacy) return { element: legacy, layout: "rail" };
  const sidebar = [...ownerDocument.querySelectorAll<HTMLElement>("nav")].find(
    (nav) => isVisible(nav) && nav.querySelector(SIDEBAR_DESTINATION_SELECTOR) !== null,
  );
  return sidebar ? { element: sidebar, layout: "sidebar" } : null;
}

/** The destination list that replaced the rail column: the one with the most entries. */
export function findSidebarDestinationList(host: HTMLElement): HTMLElement | null {
  let best: HTMLElement | null = null;
  let bestCount = 0;
  for (const list of host.querySelectorAll<HTMLElement>(SIDEBAR_NAV_LIST_SELECTOR)) {
    const count = list.querySelectorAll(SIDEBAR_DESTINATION_SELECTOR).length;
    if (count > bestCount) {
      best = list;
      bestCount = count;
    }
  }
  return best;
}

export function navigationHostSelectorMatches(element: Element): boolean {
  return (
    element.matches(LEGACY_NAVIGATION_RAIL_SELECTOR) ||
    (element.tagName === "NAV" && element.querySelector(SIDEBAR_DESTINATION_SELECTOR) !== null)
  );
}
