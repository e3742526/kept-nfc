import { type ReactNode, useLayoutEffect, useRef } from 'react';

export type BrowsePosition = { scroll: number; focus?: HTMLElement };

// A screen can stay mounted under a child, even when the visible inventory changes.
const navigationKeys = new WeakMap<object, number>();
let nextNavigationKey = 0;

export function navigationKey(screen: object) {
  const existing = navigationKeys.get(screen);
  if (existing !== undefined) return existing;
  const key = nextNavigationKey++;
  navigationKeys.set(screen, key);
  return key;
}

export function BrowseNavigationFrame({
  visible,
  position,
  onView,
  onTrigger,
  children,
}: {
  visible: boolean;
  position?: BrowsePosition;
  onView: (view: HTMLDivElement | null) => void;
  onTrigger: (trigger: HTMLElement | null) => void;
  children: ReactNode;
}) {
  const view = useRef<HTMLDivElement>(null);
  const setView = useRef(onView);
  setView.current = onView;
  useLayoutEffect(() => {
    if (!visible || !view.current) return;
    const element = view.current;
    setView.current(element);
    const focus = position?.focus;
    let observer: MutationObserver | undefined;
    function focusHeading() {
      const heading = element.querySelector('h2');
      if (!heading) return false;
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
      return true;
    }
    if (focus?.isConnected && element.contains(focus)) focus.focus({ preventScroll: true });
    else if (!focusHeading()) {
      element.focus({ preventScroll: true });
      // A scan can open a record outside the cached snapshot. Focus its title once it loads.
      observer = new MutationObserver(() => {
        if (document.activeElement !== element || focusHeading()) observer?.disconnect();
      });
      observer.observe(element, { childList: true, subtree: true });
    }
    const scroll = position?.scroll ?? 0;
    if (window.scrollY !== scroll) window.scrollTo({ top: scroll });
    return () => {
      observer?.disconnect();
      setView.current(null);
    };
  }, [position, visible]);
  const rememberTrigger = ({ target }: { target: EventTarget }) =>
    onTrigger(target instanceof Element ? target.closest('button') : null);
  return (
    <div
      ref={view}
      hidden={!visible}
      tabIndex={-1}
      onPointerDownCapture={rememberTrigger}
      onClickCapture={rememberTrigger}
      onKeyDownCapture={() => onTrigger(null)}
    >
      {children}
    </div>
  );
}
