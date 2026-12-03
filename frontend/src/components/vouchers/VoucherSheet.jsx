import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import Icon from '../ui/Icon.jsx';

export default function VoucherSheet({ title, children, footer, onClose, onBack, busy = false, focusKey, returnFocusTo }) {
  const dialog = useRef(null), heading = useRef(null), body = useRef(null);
  const id = useId();
  useEffect(() => {
    const node = dialog.current, opener = returnFocusTo || document.activeElement;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    node.showModal();
    heading.current?.focus({ preventScroll: true });
    const viewport = window.visualViewport;
    const resize = () => {
      node.style.setProperty('--voucher-viewport', `${viewport?.height || window.innerHeight}px`);
      node.style.setProperty('--voucher-keyboard', `${Math.max(0, window.innerHeight - (viewport?.height || window.innerHeight) - (viewport?.offsetTop || 0))}px`);
    };
    resize();
    viewport?.addEventListener('resize', resize);
    viewport?.addEventListener('scroll', resize);
    return () => {
      viewport?.removeEventListener('resize', resize);
      viewport?.removeEventListener('scroll', resize);
      node.close();
      document.body.style.overflow = overflow;
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    if (body.current) body.current.scrollTop = 0;
  }, [focusKey]);
  return createPortal(<dialog ref={dialog} className="voucher-sheet" aria-labelledby={id}
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}
    onClick={event => {
      if (event.target !== dialog.current || busy) return;
      const rect = dialog.current.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onClose();
    }}>
    <header className="voucher-sheet__head">
      {onBack && <button type="button" className="voucher-icon-button" aria-label="Back" disabled={busy} onClick={onBack}><Icon name="chevron-left" size={20}/></button>}
      <h2 id={id} ref={heading} tabIndex={-1}>{title}</h2>
      <button type="button" className="voucher-icon-button" aria-label="Close" disabled={busy} onClick={onClose}><Icon name="x" size={21}/></button>
    </header>
    <div ref={body} className="voucher-sheet__body">{children}</div>
    {footer && <footer className="voucher-sheet__footer">{footer}</footer>}
  </dialog>, document.body);
}
