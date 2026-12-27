// Shared event name + helper so any component can ask the global <GuideTour />
// to open without importing the React component itself (keeps the dependency
// graph acyclic: AccountHeader -> guideEvents <- GuideTour).
export const GUIDE_OPEN_EVENT = "raaid:open-guide";

/** Dispatch a window event the mounted <GuideTour /> listens for. No-op on the server. */
export function openGuide(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(GUIDE_OPEN_EVENT));
}
