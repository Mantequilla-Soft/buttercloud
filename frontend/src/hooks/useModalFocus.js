import { useEffect } from 'react';

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// Keyboard behavior for an overlay that covers the page (mobile drawer, full-screen
// sheet): while `active`, focus moves into the element, Tab and Shift+Tab stay inside
// it, and Escape calls onClose. When it deactivates, focus goes back to whatever had
// it before it opened.
export function useModalFocus(getElement, active, onClose) {
  useEffect(() => {
    if (!active) return undefined;
    const el = getElement();
    if (!el) return undefined;

    const previous = document.activeElement;
    const focusables = () => [...el.querySelectorAll(FOCUSABLE)].filter(n => n.offsetParent !== null || n === document.activeElement);
    (focusables()[0] || el).focus();

    function onKeyDown(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key !== 'Tab') return;
      const items = focusables();
      if (items.length === 0) { e.preventDefault(); return; }
      const first = items[0];
      const last = items[items.length - 1];
      if (!el.contains(document.activeElement)) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      if (previous && typeof previous.focus === 'function' && document.contains(previous)) previous.focus();
    };
  }, [active]); // eslint-disable-line react-hooks/exhaustive-deps
}

// True while the viewport is at or below the mobile breakpoint used in styles.css.
export const MOBILE_QUERY = '(max-width: 860px)';
