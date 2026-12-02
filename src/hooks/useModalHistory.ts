import { useEffect, useRef } from 'react';

const openModalStack = new Set<string>();
let modalSeq = 0;

function syncBodyAndOverlayState() {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;
  const hasOpenModal = openModalStack.size > 0;
  document.body.style.overflow = hasOpenModal ? 'hidden' : '';
  window.dispatchEvent(
    new CustomEvent('domexit:blocking_modal_toggle', { detail: { open: hasOpenModal } })
  );
}

export interface UseModalHistoryOptions {
  isOpen: boolean;
  onClose?: () => void;
  modalKey: string;
  nonDismissible?: boolean;
}

/**
 * Coordinates browser/Telegram Back-button (`popstate`) closing, body scroll lock,
 * and floating-widget suppression across all overlay dialogs and mobile sheets.
 */
export function useModalHistory({
  isOpen,
  onClose,
  modalKey,
  nonDismissible = false,
}: UseModalHistoryOptions) {
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!isOpen || typeof window === 'undefined') return;

    const entryId = `${modalKey}:${++modalSeq}`;
    openModalStack.add(entryId);
    syncBodyAndOverlayState();

    let closedViaPopstate = false;

    if (!nonDismissible) {
      try {
        window.history.pushState({ ...(window.history.state || {}), domexitModal: entryId }, '');
      } catch {
        // Ignore restricted history contexts
      }
    }

    const handlePopState = () => {
      if (nonDismissible) {
        try {
          window.history.pushState({ ...(window.history.state || {}), domexitModal: entryId }, '');
        } catch {}
        return;
      }
      closedViaPopstate = true;
      onCloseRef.current?.();
    };

    window.addEventListener('popstate', handlePopState);

    return () => {
      window.removeEventListener('popstate', handlePopState);
      openModalStack.delete(entryId);
      syncBodyAndOverlayState();

      if (!nonDismissible && !closedViaPopstate) {
        try {
          if (window.history.state?.domexitModal === entryId) {
            window.history.back();
          }
        } catch {
          // Ignore history cleanup errors
        }
      }
    };
  }, [isOpen, modalKey, nonDismissible]);
}
