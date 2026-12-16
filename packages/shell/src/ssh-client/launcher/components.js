// Presentation primitives of the SSH panel. The factory receives React
// and the injected document; the components stay free of data fetching,
// state shapes and business rules.

import { statusTextFor } from './normalize.js';

export function createComponents(React, injectedDocument) {
  const { createElement: h, cloneElement, useId, useRef, useEffect } = React;

function Button({ kind = 'secondary', children, ...props }) {
  return h('button', { type: 'button', ...props, className: `wsh-ssh-button${props.className ? ' ' + props.className : ''}`, 'data-kind': kind }, children);
}
function Field({ label, hint, error, children }) {
  const id = useId();
  return h('div', { className: 'wsh-ssh-field' },
    h('label', { htmlFor: id }, label),
    React.cloneElement(children, { id, 'aria-invalid': error ? true : undefined, 'aria-describedby': hint || error ? `${id}-hint` : undefined }),
    error || hint ? h('p', { id: `${id}-hint`, className: error ? 'wsh-ssh-error-text' : 'wsh-ssh-muted', role: error ? 'alert' : undefined }, error || hint) : null);
}
function Notice({ notice, onDismiss, t }) {
  if (!notice?.code) return null;
  const error = notice.kind === 'error';
  return h('div', { className: `wsh-ssh-notice${error ? ' wsh-ssh-notice-error' : ''}`, role: error ? 'alert' : 'status' },
    h('span', null, statusTextFor(t, notice)),
    onDismiss ? h('button', { type: 'button', className: 'wsh-ssh-link', 'aria-label': t('dismiss'), onClick: onDismiss }, '×') : null);
}

/** Non-modal popup menu: Escape, outside pointerdown and focus return live here. */
function MoreMenu({ label, items, onClose, getFocusTarget }) {
  const ref = useRef(null);
  const focusTarget = useRef(typeof getFocusTarget === 'function' ? getFocusTarget() : null);
  const latest = useRef(onClose);
  latest.current = onClose;
  useEffect(() => {
    const node = ref.current;
    [...(node?.querySelectorAll?.('button:not([disabled])') ?? [])][0]?.focus?.({ preventScroll: true });
    const doc = node?.ownerDocument ?? injectedDocument;
    const onPointer = (event) => {
      if (node && !node.contains(event.target)) latest.current?.('outside');
    };
    doc?.addEventListener?.('pointerdown', onPointer, true);
    return () => {
      doc?.removeEventListener?.('pointerdown', onPointer, true);
      const previous = focusTarget.current;
      focusTarget.current = null;
      if (previous?.isConnected !== false) previous?.focus?.({ preventScroll: true });
    };
  }, []);
  const keyDown = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault?.(); event.stopPropagation?.();
      latest.current?.('escape');
      return;
    }
    if (event.key !== 'Tab') return;
    const list = [...(ref.current?.querySelectorAll?.('button:not([disabled])') ?? [])];
    if (!list.length) { event.preventDefault?.(); ref.current?.focus?.(); return; }
    const active = ref.current?.ownerDocument?.activeElement;
    if (event.shiftKey && active === list[0]) { event.preventDefault?.(); list[list.length - 1].focus?.(); }
    else if (!event.shiftKey && active === list[list.length - 1]) { event.preventDefault?.(); list[0].focus?.(); }
  };
  return h('div', { ref, className: 'wsh-ssh-menu', role: 'menu', 'aria-label': label, tabIndex: -1, onKeyDown: keyDown },
    items.map((item, index) => h('button', {
      key: index, type: 'button', role: 'menuitem', disabled: item.disabled,
      className: item.danger ? 'wsh-ssh-menu-danger' : undefined,
      title: item.hint || undefined,
      onClick: () => latest.current?.('action', item.action),
    }, item.label)));
}

/** Dialog shell: focuses its own subtree, handles Escape, restores focus once. */
function Dialog({ title, children, onClose, busy = false, t }) {
  const ref = useRef(null);
  const previous = useRef(null);
  const latest = useRef({ onClose, busy });
  latest.current = { onClose, busy };
  const titleId = useId();
  useEffect(() => {
    const node = ref.current;
    const doc = node?.ownerDocument ?? injectedDocument;
    previous.current = doc?.activeElement ?? null;
    const onKey = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault?.(); event.stopPropagation?.();
      if (!latest.current.busy) latest.current.onClose?.('escape');
    };
    doc?.addEventListener?.('keydown', onKey, true);
    const onTab = (event) => {
      if (event.key !== 'Tab') return;
      const items = [...(node?.querySelectorAll?.('button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),a[href],[tabindex="0"]') ?? [])];
      if (!items.length) { event.preventDefault?.(); node?.focus?.(); return; }
      const active = node?.ownerDocument?.activeElement;
      if (event.shiftKey && (active === items[0] || active === node)) { event.preventDefault?.(); items[items.length - 1].focus?.(); }
      else if (!event.shiftKey && active === items[items.length - 1]) { event.preventDefault?.(); items[0].focus?.(); }
    };
    node?.addEventListener?.('keydown', onTab);
    const target = node?.querySelector?.('[data-autofocus]:not([disabled])') ?? node;
    target?.focus?.({ preventScroll: true });
    return () => {
      doc?.removeEventListener?.('keydown', onKey, true);
      node?.removeEventListener?.('keydown', onTab);
      const element = previous.current;
      previous.current = null;
      if (element?.isConnected !== false) element?.focus?.({ preventScroll: true });
    };
  }, []);
  return h('div', { className: 'wsh-ssh-dialog-backdrop' },
    h('section', { ref, className: 'wsh-ssh-dialog', role: 'dialog', 'aria-modal': true, 'aria-labelledby': titleId, 'aria-busy': busy, tabIndex: -1 },
      h('header', { className: 'wsh-ssh-dialog-header' },
        h('h2', { id: titleId }, title),
        h(Button, { onClick: () => { if (!busy) onClose?.('close'); }, disabled: busy, 'aria-label': t('close'), title: busy ? t('busy') : t('close') }, '×')),
      h('div', { className: 'wsh-ssh-dialog-body' }, children)));
}

function ConfirmPanel({ message, confirmLabel, busyLabel, busy, danger, onConfirm, onCancel, error, t }) {
  return h(React.Fragment, null,
    h('p', { className: 'wsh-ssh-muted' }, message),
    h(Notice, { notice: error, t }),
    h('footer', { className: 'wsh-ssh-dialog-footer' },
      h(Button, { onClick: onCancel, disabled: busy, 'data-autofocus': true }, t('cancel')),
      h(Button, { kind: danger ? 'danger' : 'primary', onClick: onConfirm, disabled: busy }, t(busy ? busyLabel : confirmLabel))));
}
  return { Button, Field, Notice, MoreMenu, Dialog, ConfirmPanel };
}

export function buildCss() {
  return [
    // All colors, radii, focus and shadows come from --dsw-* tokens; component variables are aliases only.
    '.wsh-ssh{--ssh-bg:var(--dsw-alias-bg-base);--ssh-panel:var(--dsw-alias-bg-layer-1);--ssh-border:var(--dsw-alias-border-l1);--ssh-border-strong:var(--dsw-alias-border-l2);--ssh-text:var(--dsw-alias-label-primary);--ssh-muted:var(--dsw-alias-label-secondary);--ssh-hover:var(--dsw-alias-button-ghost-active-fill);--ssh-primary:var(--dsw-alias-brand-primary);--ssh-inverted:var(--dsw-alias-label-primary-inverted);--ssh-error:var(--dsw-alias-state-error-primary);--ssh-success:var(--dsw-alias-state-success-primary);--ssh-idle:var(--dsw-alias-state-idle-primary);--ssh-focus:var(--dsw-focus-ring-color);--ssh-radius:var(--dsw-radius-md);color:var(--ssh-text);background:var(--ssh-bg);font:inherit;font-family:var(--dsw-font-family,inherit);font-size:13px;line-height:1.5;min-width:0;min-height:0;display:grid;container-type:inline-size}',
    '.wsh-ssh[data-active=false]{display:none}.wsh-ssh *{box-sizing:border-box}.wsh-ssh h2,.wsh-ssh h3,.wsh-ssh p{margin:0}.wsh-ssh h2{font-size:16px;line-height:1.4;font-weight:650}.wsh-ssh h3{font-size:13px;font-weight:650}.wsh-ssh code{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;overflow-wrap:anywhere}',
    '.wsh-ssh :is(button,input,[tabindex]):focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--ssh-focus);outline-offset:2px}',
    '.wsh-ssh-layout{display:grid;grid-template-columns:minmax(240px,300px) minmax(0,1fr);min-width:0;min-height:0}',
    '.wsh-ssh-sidebar{border-right:1px solid var(--ssh-border);padding:16px 12px;display:grid;gap:12px;align-content:start;min-width:0}',
    '.wsh-ssh-sidebar-header{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap}',
    '.wsh-ssh-sidebar-actions,.wsh-ssh-actions,.wsh-ssh-host-actions,.wsh-ssh-connection-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}',
    '.wsh-ssh-button{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:30px;padding:4px 10px;border:1px solid var(--ssh-border-strong);border-radius:var(--dsw-radius-sm);background:transparent;color:var(--ssh-text);font:inherit;font-size:12px;cursor:pointer;white-space:normal;text-align:center;max-width:100%}',
    '.wsh-ssh-button:hover:not(:disabled){background:var(--ssh-hover)}.wsh-ssh-button[data-kind=primary]{background:var(--ssh-primary);border-color:var(--ssh-primary);color:var(--ssh-inverted)}.wsh-ssh-button[data-kind=danger]{color:var(--ssh-error)}.wsh-ssh-button:disabled{opacity:.5;cursor:not-allowed}',
    '.wsh-ssh-muted{color:var(--ssh-muted);font-size:12px}.wsh-ssh-status{color:var(--ssh-muted);font-size:12px;padding:2px 0}.wsh-ssh-error-text{color:var(--ssh-error);font-size:12px}',
    '.wsh-ssh-notice{margin:0;padding:8px 10px;border:1px solid var(--ssh-border);border-radius:var(--dsw-radius-sm);display:flex;align-items:flex-start;justify-content:space-between;gap:10px;font-size:12px;overflow-wrap:anywhere}.wsh-ssh-notice-error{border-color:var(--ssh-error);color:var(--ssh-error)}',
    '.wsh-ssh-progress{margin:0;padding:8px 10px;border:1px solid var(--ssh-border-strong);border-radius:var(--dsw-radius-sm);background:var(--ssh-panel);display:flex;align-items:center;gap:8px;font-size:12px;line-height:1.5;overflow-wrap:anywhere}',
    '.wsh-ssh-progress:before{content:"";width:12px;height:12px;flex:none;border-radius:50%;border:2px solid var(--ssh-border-strong);border-top-color:var(--ssh-primary);animation:wsh-ssh-spin .9s linear infinite}',
    '@keyframes wsh-ssh-spin{to{transform:rotate(360deg)}}',
    '.wsh-ssh-link{align-self:flex-start;border:0;background:transparent;color:inherit;font:inherit;font-size:15px;line-height:1;padding:2px 4px;cursor:pointer;border-radius:var(--dsw-radius-xs)}.wsh-ssh-link:hover{background:var(--ssh-hover)}',
    '.wsh-ssh-build-approval{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}',
    '.wsh-ssh-connections,.wsh-ssh-hosts,.wsh-ssh-ports,.wsh-ssh-picker{list-style:none;margin:0;padding:0;display:grid;gap:4px}',
    '.wsh-ssh-connection{position:relative;border:1px solid transparent;border-radius:var(--ssh-radius);padding:8px 8px 8px 10px;display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:8px}',
    '.wsh-ssh-connection:hover{background:var(--ssh-hover)}.wsh-ssh-connection[data-selected=true]{background:var(--ssh-hover);border-color:var(--ssh-border-strong);box-shadow:inset 3px 0 var(--ssh-primary)}',
    '.wsh-ssh-connection-main{display:flex;align-items:center;gap:8px;min-width:0}',
    '.wsh-ssh-connection-select{display:flex;align-items:center;gap:8px;flex:1;min-width:0;border:0;background:transparent;color:inherit;font:inherit;text-align:left;padding:2px;border-radius:var(--dsw-radius-xs);cursor:pointer}',
    '.wsh-ssh-connection-text{display:grid;min-width:0;gap:2px}.wsh-ssh-connection-text strong{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.wsh-ssh-connection-meta{color:var(--ssh-muted);font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.wsh-ssh-connection-alias{color:var(--ssh-muted);font-size:11px;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.wsh-ssh-dot{width:8px;height:8px;border-radius:50%;flex:none;background:var(--ssh-idle)}.wsh-ssh-dot[data-state=connected]{background:var(--ssh-success)}',
    '.wsh-ssh-switch{appearance:none;-webkit-appearance:none;width:32px;height:18px;border-radius:999px;border:1px solid var(--ssh-border-strong);background:var(--dsw-alias-fill-l1);position:relative;flex:none;cursor:pointer;transition:background .15s ease}',
    '.wsh-ssh-switch:before{content:"";position:absolute;top:2px;left:2px;width:12px;height:12px;border-radius:50%;background:var(--dsw-alias-switch-thumb);box-shadow:var(--dsw-shadow-lv1);transition:transform .15s ease}',
    '.wsh-ssh-switch:checked{background:var(--ssh-primary)}.wsh-ssh-switch:checked:before{transform:translateX(14px)}.wsh-ssh-switch:disabled{opacity:.5;cursor:not-allowed}',
    '.wsh-ssh-more{border:1px solid transparent;background:transparent;color:inherit;font:inherit;font-size:15px;line-height:1;padding:2px 7px;border-radius:var(--dsw-radius-xs);cursor:pointer}.wsh-ssh-more:hover:not(:disabled){background:var(--ssh-hover)}.wsh-ssh-more:disabled{opacity:.5;cursor:not-allowed}',
    '.wsh-ssh-menu{position:absolute;right:8px;top:calc(100% - 2px);z-index:5;min-width:180px;display:grid;padding:4px;border:1px solid var(--ssh-border-strong);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-overlay);box-shadow:var(--dsw-shadow-lv2)}',
    '.wsh-ssh-menu button{border:0;background:transparent;color:inherit;font:inherit;font-size:12px;text-align:left;padding:7px 9px;border-radius:var(--dsw-radius-xs);cursor:pointer}.wsh-ssh-menu button:hover:not(:disabled){background:var(--ssh-hover)}.wsh-ssh-menu button:disabled{opacity:.5;cursor:not-allowed}.wsh-ssh-menu-danger{color:var(--ssh-error)}',
    '.wsh-ssh-detail{min-width:0;padding:16px 18px;display:grid;gap:14px;align-content:start}',
    '.wsh-ssh-detail-header{display:grid;gap:10px;min-width:0}',
    '.wsh-ssh-detail-heading{display:flex;align-items:flex-start;justify-content:space-between;gap:14px;flex-wrap:wrap}',
    '.wsh-ssh-detail-title{display:grid;gap:4px;min-width:0}.wsh-ssh-detail-title code{color:var(--ssh-muted)}',
    '.wsh-ssh-state{display:inline-flex;align-items:center;gap:6px;color:var(--ssh-muted);font-size:12px}',
    '.wsh-ssh-host{border:1px solid var(--ssh-border);border-radius:var(--ssh-radius);padding:10px 12px;display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap;min-width:0;background:var(--ssh-panel)}',
    '.wsh-ssh-host-text{display:grid;gap:3px;min-width:0;flex:1}.wsh-ssh-host-text strong{font-weight:650;overflow-wrap:anywhere}',
    '.wsh-ssh-host-meta{display:flex;flex-wrap:wrap;gap:4px 14px;color:var(--ssh-muted);font-size:11px}.wsh-ssh-host-id{color:var(--ssh-muted)}',
    '.wsh-ssh-empty{padding:24px 18px;display:grid;gap:8px;align-content:center;justify-items:start;color:var(--ssh-muted)}.wsh-ssh-empty strong{color:var(--ssh-text)}',
    '.wsh-ssh-dialog-backdrop{position:fixed;inset:0;z-index:70;display:grid;place-items:center;padding:16px;background:var(--dsw-alias-bg-mask-2)}',
    '.wsh-ssh-dialog{width:min(620px,100%);max-height:min(86vh,720px);overflow:auto;display:grid;gap:14px;padding:0;border:1px solid var(--ssh-border-strong);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-1);color:var(--ssh-text);box-shadow:var(--dsw-shadow-lv3)}',
    '.wsh-ssh-dialog:focus-visible{outline:none}.wsh-ssh-dialog-header{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 18px;border-bottom:1px solid var(--ssh-border)}',
    '.wsh-ssh-dialog-body{padding:16px 18px;display:grid;gap:14px;min-width:0}.wsh-ssh-dialog-footer{display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap}',
    '.wsh-ssh-field{display:grid;gap:5px;min-width:0}.wsh-ssh-field label{font-size:12px;font-weight:600}',
    '.wsh-ssh-input{width:100%;min-width:0;min-height:32px;padding:6px 9px;border:1px solid var(--ssh-border-strong);border-radius:var(--dsw-radius-sm);background:var(--ssh-bg);color:var(--ssh-text);font:inherit;font-size:12px}.wsh-ssh-input[aria-invalid=true]{border-color:var(--ssh-error)}',
    '.wsh-ssh-facts{display:grid;grid-template-columns:minmax(90px,140px) minmax(0,1fr);gap:8px 16px;margin:0;font-size:12px}.wsh-ssh-facts dt{color:var(--ssh-muted)}.wsh-ssh-facts dd{margin:0;overflow-wrap:anywhere}',
    '.wsh-ssh-section{display:grid;gap:10px;padding-top:12px;border-top:1px solid var(--ssh-border);min-width:0}',
    '.wsh-ssh-ports li{display:grid;grid-template-columns:minmax(0,1fr) auto auto;align-items:center;gap:8px;padding:6px 0;border-bottom:1px solid var(--ssh-border);min-width:0}',
    '.wsh-ssh-port-state{color:var(--ssh-muted);font-size:11px}',
    '.wsh-ssh-port-form{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;align-items:start}.wsh-ssh-port-form .wsh-ssh-actions{grid-column:1/-1}',
    '.wsh-ssh-search{display:flex;gap:8px;align-items:flex-end}.wsh-ssh-search .wsh-ssh-field{flex:1}',
    '.wsh-ssh-picker{border:1px solid var(--ssh-border);border-radius:var(--dsw-radius-sm);max-height:200px;overflow:auto}.wsh-ssh-picker li+li{border-top:1px solid var(--ssh-border)}',
    '.wsh-ssh-picker-row{display:flex;align-items:baseline;justify-content:space-between;gap:10px;width:100%;border:0;background:transparent;color:inherit;font:inherit;text-align:left;padding:8px 10px;cursor:pointer}.wsh-ssh-picker-row:hover{background:var(--ssh-hover)}.wsh-ssh-picker-row[aria-pressed=true]{background:var(--ssh-hover);box-shadow:inset 3px 0 var(--ssh-primary)}.wsh-ssh-picker-row code{color:var(--ssh-muted)}',
    '.wsh-ssh-add-form{display:grid;gap:12px}',
    '.wsh-ssh-sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}',
    '@container(max-width:640px){.wsh-ssh-layout{grid-template-columns:minmax(0,1fr)}.wsh-ssh-sidebar{border-right:0;border-bottom:1px solid var(--ssh-border)}.wsh-ssh-detail{padding:12px}.wsh-ssh-port-form{grid-template-columns:minmax(0,1fr)}.wsh-ssh-facts{grid-template-columns:minmax(80px,120px) minmax(0,1fr)}.wsh-ssh-connection{grid-template-columns:minmax(0,1fr);row-gap:6px}.wsh-ssh-connection-actions{justify-self:end}}',
    '@media(max-width:520px){.wsh-ssh-dialog{width:calc(100vw - 16px);max-height:calc(100dvh - 16px)}.wsh-ssh-dialog-header,.wsh-ssh-dialog-body{padding:12px 14px}.wsh-ssh-search{flex-direction:column;align-items:stretch}}',
    '@media(prefers-reduced-motion:reduce){.wsh-ssh-switch,.wsh-ssh-switch:before{transition:none}.wsh-ssh-progress:before{animation:none}}',
  ].join('\n');
}
