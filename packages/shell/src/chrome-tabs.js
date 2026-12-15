// Reusable Chrome-style workspace tab strip.
// React, document and window are injected so this module stays import-free and
// can be concatenated by the Shell build without extra runtime dependencies.
// All colors come from official --dsw-* tokens or from the component's own
// --ct-* variables derived from those tokens; theme changes need no rebuild.
const DEFAULT_LABELS = { tablist: '工作区页签', newTab: '新建工作区', close: '关闭页签', edit: '编辑页签名称与彩色标记',
  tabMenu: '页签菜单', connected: '已连接', disconnected: '未连接', moved: '已移动：', restored: '已恢复页签顺序' };
const isText = (value) => typeof value === 'string' && value !== '';
const attempt = (run, fallback = null) => { try { return run(); } catch { return fallback; } };

// A press becomes a drag once it travels this far on either axis.
const DRAG_THRESHOLD = 4;
// Auto-scroll starts inside this distance from the strip viewport edges.
const EDGE_ZONE = 32, EDGE_STEP = 16;
// Reorder transition: long enough to read as motion, short enough to stay out
// of the way of the next midpoint crossing.
const FLIP_DURATION = 140, FLIP_EASING = 'cubic-bezier(.2,0,0,1)';
// The floating copy tilts with horizontal travel, capped so it stays readable.
const GHOST_TILT_MAX = 2, GHOST_TILT_DISTANCE = 60;
const CONTROL_TAGS = new Set(['BUTTON', 'A', 'INPUT', 'SELECT', 'TEXTAREA', 'OPTION']);
const TAB_MARKERS = ['data-chrome-tab-close', 'data-chrome-tab-add', 'data-chrome-tab-edit'];
const MENU_KEYS = ['Escape', 'ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' '];

// Animation handles are optional; cancellation is best-effort cleanup.
function cancelAnimation(animation) {
  // Animation cancellation is best effort; cleanup continues.
  try { animation?.cancel?.(); } catch {}
}
const markerColor = (appearance) => (isText(appearance?.color) ? appearance.color : null);
const measureRect = (node) => attempt(() => {
  if (!node || typeof node.getBoundingClientRect !== 'function') return null;
  const rect = node.getBoundingClientRect();
  return rect && Number.isFinite(rect.left) && Number.isFinite(rect.width) && rect.width >= 0 ? rect : null;
}, null);
const coordinate = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);

// Direct manipulation stays available when motion is reduced; only the cosmetic
// tilt and the reorder animation are dropped.
const prefersReducedMotion = (win) => attempt(() => typeof win?.matchMedia === 'function'
  && win.matchMedia('(prefers-reduced-motion: reduce)')?.matches === true, false);

// Interactive descendants (close button, add button, links, form controls) must
// never start a drag, even if a host forgets to stop propagation.
const isControlNode = (start) => {
  for (let node = start, depth = 0; node && depth < 8; depth += 1, node = node.parentElement ?? node.parentNode ?? null) {
    const role = attempt(() => (typeof node.getAttribute === 'function' ? node.getAttribute('role') : null)), marker = attempt(() => typeof node.hasAttribute === 'function' && TAB_MARKERS.some((name) => node.hasAttribute(name)), false);
    const tag = isText(node.tagName) ? node.tagName.toUpperCase() : '';
    if (CONTROL_TAGS.has(tag) || node.isContentEditable === true || ['button', 'menuitem', 'link'].includes(role) || marker) return true;
  }
  return false;
};

const encodeId = (value) => attempt(() => encodeURIComponent(String(value)), 'tab');
const normalizedLabels = (value) => Object.fromEntries(Object.keys(DEFAULT_LABELS).map((key) =>
  [key, value && typeof value === 'object' && isText(value[key]) ? value[key] : DEFAULT_LABELS[key]]));
const tabTitle = (tab, appearance) => (isText(appearance?.name) ? appearance.name
  : isText(tab?.title) && tab.title.trim() ? tab.title : String(tab?.id ?? ''));
const appearanceOf = (tab, resolver) => { const value = typeof resolver === 'function' ? attempt(() => resolver(tab)) : null; return value && typeof value === 'object' ? value : null; };
const canEditTab = (tab, predicate, handler) => typeof handler === 'function' && (typeof predicate !== 'function' || attempt(() => predicate(tab) === true, false));
const isClosable = (tab) => Boolean(tab) && tab.id !== 'local' && tab.kind !== 'local' && tab.closable !== false;
const mapRef = (map, id) => (node) => (node ? map.set(id, node) : map.delete(id));
// Focus restoration is best effort; it must never break a gesture.
const focusNode = (node) => { if (node && typeof node.focus === 'function') try { node.focus({ preventScroll: true }); } catch {} };

export function createChromeTabs(React, deps = {}) {
  if (!React || typeof React.createElement !== 'function') throw new TypeError('createChromeTabs requires React with createElement');
  const { useRef, useState, useEffect } = React;
  if (typeof useRef !== 'function' || typeof useState !== 'function' || typeof useEffect !== 'function') throw new TypeError('createChromeTabs requires React hooks');
  const h = React.createElement;
  // Layout effects are required to measure before paint; the fallback keeps the
  // factory importable in renderers that only expose useEffect.
  const useLayout = typeof React.useLayoutEffect === 'function' ? React.useLayoutEffect : useEffect;
  const doc = deps.document ?? globalThis.document ?? null, win = deps.window ?? globalThis.window ?? null;
  const schedule = (callback) => typeof win?.requestAnimationFrame === 'function'
    ? win.requestAnimationFrame(callback) : (typeof setTimeout === 'function' ? setTimeout(callback, 16) : 0);
  const unschedule = (handle) => {
    if (typeof win?.cancelAnimationFrame === 'function') win.cancelAnimationFrame(handle); else if (typeof clearTimeout === 'function') clearTimeout(handle);
  };

  function ChromeTabStrip(props) {
    const { tabs, activeId, onSelect, onClose, onAdd, onMove, getStatus, getAppearance, canEdit, onEdit, ids,
      idPrefix = 'chrome-tab', labels, dragRegion = true, className, menu: menuConfig } = props ?? {};
    const copy = normalizedLabels(labels), list = Array.isArray(tabs) ? tabs : [];
    const prefix = isText(idPrefix) ? idPrefix : 'chrome-tab';
    const tabbableId = list.some((tab) => tab.id === activeId) ? activeId : list[0]?.id;
    const [draggingId, setDraggingId] = useState(null), [announcement, setAnnouncement] = useState(''), [menu, setMenu] = useState(null);
    const refs = useRef(null);
    refs.current ??= { mounted: false, scroller: null, shells: new Map(), bodies: new Map(), drag: null, suppressClick: false,
      latest: null, root: null, ghost: null, positions: new Map(), order: '', animations: new Map(), menuNode: null, menuItems: new Map(), menuFocus: null };
    const store = refs.current;
    store.latest = { tabs: list, activeId, copy, onSelect, onClose, onAdd, onMove, getStatus, getAppearance, canEdit, onEdit, ids, menu: menuConfig };
    const halt = (event) => { event?.preventDefault?.(); event?.stopPropagation?.(); };
    const span = (kind, props, content) => h('span', { key: kind, className: `ct-${kind}`, ...props }, content);

    // A reorder is the only layout change that should animate. Comparing the id
    // sequence filters out selection, status refreshes and window resizes, which
    // also change measured rects but must not animate.
    useLayout(() => {
      const current = store.latest.tabs;
      const next = new Map(current.map((tab) => [tab.id, measureRect(store.shells.get(tab.id))]).filter(([, rect]) => rect));
      for (const [id, animation] of store.animations) {
        if (next.has(id)) continue;
        store.animations.delete(id);
        // A removed tab's animation is already gone.
        cancelAnimation(animation);
      }
      const currentOrder = current.map((tab) => String(tab.id)).join('\u0000');
      if (store.order && store.order !== currentOrder && !prefersReducedMotion(win)) {
        for (const { id } of current) {
          const node = store.shells.get(id), before = store.positions.get(id), after = next.get(id);
          if (!node || !before || !after || typeof node.animate !== 'function') continue;
          const dx = before.left - after.left, dy = before.top - after.top;
          if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
          // The newer animation replaces it.
          cancelAnimation(store.animations.get(id)); store.animations.delete(id);
          // Animation support is optional; the order has already changed.
          const frames = [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0px, 0px)' }];
          const animation = attempt(() => node.animate(frames, { duration: FLIP_DURATION, easing: FLIP_EASING }));
          if (animation) store.animations.set(id, animation);
        }
      }
      store.order = currentOrder; store.positions = next;
      if (store.drag?.started) positionGhost(store.drag);
    });
    useEffect(() => {
      store.mounted = true;
      return () => {
        // Unmount continues.
        for (const animation of store.animations.values()) cancelAnimation(animation);
        store.animations.clear(); store.positions.clear(); store.mounted = false;
        if (store.drag) finishDrag(store.drag, 'cancel', { silent: true });
      };
    }, []);
    // A host may remove the dragged record while the pointer is still down.
    useEffect(() => {
      const drag = store.drag;
      if (drag && !drag.ended && !list.some((tab) => tab.id === drag.id)) finishDrag(drag, 'cancel');
    }, [list]);

    const activateTab = (target, force = false) => {
      const select = store.latest.onSelect;
      if (typeof select === 'function' && (force || target.id !== store.latest.activeId)) select(target.id);
      focusNode(store.bodies.get(target.id)); };
    const announceMove = (id, index) => {
      const tab = store.latest.tabs.find((item) => item.id === id), title = tabTitle(tab ?? { id }, appearanceOf(tab, store.latest.getAppearance));
      const label = store.latest.copy.moved, message = typeof label === 'function' ? label(title, index + 1) : `${label}${title}（${index + 1}）`;
      if (store.mounted) setAnnouncement(String(message));
    };
    // The destination index is expressed in the resulting array, i.e. after the
    // dragged tab has been removed from its current position.
    const computeTarget = (clientX, draggedId) => {
      const tabs = store.latest.tabs, index = tabs.reduce((count, tab) => {
        if (tab.id === draggedId) return count;
        const rect = measureRect(store.shells.get(tab.id));
        return rect && clientX > rect.left + rect.width / 2 ? count + 1 : count;
      }, 0);
      return Math.max(0, Math.min(index, Math.max(0, tabs.length - 1)));
    };
    const applyMove = (id, index, announce) => {
      const move = store.latest.onMove;
      // A host callback must not leave a captured pointer behind.
      attempt(() => { if (typeof move === 'function') move(id, index); });
      if (announce) announceMove(id, index); };
    // The copy is positioned against the strip root, not the viewport, so an
    // ancestor with a transform or filter cannot move it.
    const ghostTransform = (drag) => {
      const root = measureRect(store.root), x = drag.lastX - (root ? root.left : 0) - drag.grabX, y = drag.lastY - (root ? root.top : 0) - drag.grabY;
      const tilt = drag.reduced ? 0 : Math.max(-GHOST_TILT_MAX, Math.min(GHOST_TILT_MAX, (drag.lastX - drag.startX) / GHOST_TILT_DISTANCE));
      return `translate3d(${x}px, ${y}px, 0) rotate(${tilt}deg)`;
    };
    const positionGhost = (drag) => {
      // The copy is cosmetic; a style failure must not break the gesture.
      if (drag && store.ghost?.style) attempt(() => { store.ghost.style.transform = ghostTransform(drag); });
    };
    const edgeSpeed = (clientX) => {
      const rect = measureRect(store.scroller);
      if (!rect) return 0;
      const left = rect.left + EDGE_ZONE, right = rect.right - EDGE_ZONE;
      if (!(clientX < left || clientX > right)) return 0;
      const dir = clientX < left ? -1 : 1;
      return dir * Math.max(2, Math.round(EDGE_STEP * Math.min(1, (dir < 0 ? left - clientX : clientX - right) / EDGE_ZONE)));
    };
    const canScroll = (scroller, delta) => {
      if (!scroller) return false;
      const max = Math.max(0, coordinate(scroller.scrollWidth) - coordinate(scroller.clientWidth)), current = Math.max(0, coordinate(scroller.scrollLeft));
      return max > 0 && (delta < 0 ? current > 0 : current < max);
    };
    const stopAutoScroll = (drag) => { if (!drag || drag.frame == null) return; unschedule(drag.frame); drag.frame = null; };
    const stepAutoScroll = (drag) => {
      drag.frame = null;
      const scroller = store.scroller;
      if (!drag || drag.ended || store.drag !== drag || !scroller) return;
      const speed = edgeSpeed(drag.lastX);
      if (!speed || !canScroll(scroller, speed)) return;
      const max = Math.max(0, coordinate(scroller.scrollWidth) - coordinate(scroller.clientWidth)), before = Math.max(0, coordinate(scroller.scrollLeft));
      const next = Math.max(0, Math.min(max, before + speed));
      if (next !== before) { scroller.scrollLeft = next; updateTarget(drag, drag.lastX); drag.frame = schedule(() => stepAutoScroll(drag)); }
    };
    const updateEdgeScroll = (drag, clientX) => {
      if (!drag || drag.ended) return;
      const speed = edgeSpeed(clientX); if (!speed) return stopAutoScroll(drag);
      if (drag.frame == null && canScroll(store.scroller, speed)) drag.frame = schedule(() => stepAutoScroll(drag)); };
    const updateTarget = (drag, clientX) => {
      if (!drag || drag.ended || !drag.started) return;
      const target = computeTarget(clientX, drag.id);
      if (target !== drag.lastTarget) { drag.lastTarget = target; applyMove(drag.id, target, true); }
    };
    const toggleEscape = (drag, on) => {
      if (!on) {
        if (!drag?.keyHandler) return;
        if (doc && typeof doc.removeEventListener === 'function') doc.removeEventListener('keydown', drag.keyHandler, true);
        drag.keyHandler = null; return;
      }
      if (!doc || typeof doc.addEventListener !== 'function') return;
      drag.keyHandler = (event) => { if (drag.ended || event?.key !== 'Escape') return; halt(event); finishDrag(drag, 'restore'); };
      doc.addEventListener('keydown', drag.keyHandler, true); };
    const releaseCapture = (drag) => {
      const shell = drag?.shell;
      if (!shell || !drag.captured) return;
      drag.captured = false;
      // Capture is already gone; cleanup continues.
      attempt(() => (typeof shell.hasPointerCapture !== 'function' || shell.hasPointerCapture(drag.pointerId)) && shell.releasePointerCapture?.(drag.pointerId)); };
    const beginDrag = (drag) => {
      if (!drag || drag.started || drag.ended) return;
      drag.started = true;
      const rect = (drag.rect = measureRect(drag.shell));
      drag.grabX = rect ? drag.startX - rect.left : 0; drag.grabY = rect ? drag.startY - rect.top : 0;
      drag.reduced = prefersReducedMotion(win);
      drag.captured = attempt(() => (drag.shell?.setPointerCapture?.(drag.pointerId), true), false);
      toggleEscape(drag, true);
      if (store.mounted) { setAnnouncement(''); setDraggingId(drag.id); }
    };
    const finishDrag = (drag, mode, config = {}) => {
      if (!drag || drag.ended) return;
      const wasStarted = drag.started;
      if (wasStarted && mode !== 'cancel') {
        const tabs = store.latest.tabs, current = tabs.findIndex((tab) => tab.id === drag.id);
        const target = mode === 'commit' ? computeTarget(drag.lastX, drag.id) : Math.max(0, Math.min(drag.originIndex, Math.max(0, tabs.length - 1)));
        if (mode === 'commit' ? target !== drag.lastTarget : current >= 0 && current !== target) {
          if (mode === 'commit') drag.lastTarget = target;
          applyMove(drag.id, target, mode === 'commit');
        }
      }
      drag.ended = true; stopAutoScroll(drag); toggleEscape(drag, false); releaseCapture(drag);
      if (wasStarted) store.suppressClick = true;
      if (store.drag === drag) store.drag = null;
      if (config.silent || !store.mounted) return;
      setDraggingId(null);
      if (mode !== 'commit') setAnnouncement(mode === 'cancel' ? '' : store.latest.copy.restored); };
    const dragFor = (event) => (event && store.drag && !store.drag.ended && event.pointerId === store.drag.pointerId ? store.drag : null);
    const onPointerDown = (tab, event) => {
      if (!event || event.button !== 0 || event.isPrimary === false || isControlNode(event.target)) return;
      const existing = store.drag;
      if (existing && existing.started && !existing.ended && existing.pointerId !== event.pointerId) return;
      if (existing) finishDrag(existing, 'cancel');
      const originIndex = list.findIndex((item) => item.id === tab.id);
      if (originIndex < 0) return;
      store.suppressClick = false;
      const clientX = coordinate(event.clientX), clientY = coordinate(event.clientY);
      store.drag = { id: tab.id, pointerId: event.pointerId, startX: clientX, startY: clientY, lastX: clientX, lastY: clientY,
        originIndex, lastTarget: originIndex, shell: store.shells.get(tab.id) ?? event.currentTarget ?? null,
        started: false, ended: false, captured: false, frame: null, keyHandler: null };
    };
    const onPointerMove = (event) => {
      const drag = dragFor(event);
      if (!drag) return;
      drag.lastX = coordinate(event.clientX); drag.lastY = coordinate(event.clientY);
      if (!drag.started) {
        if (Math.max(Math.abs(drag.lastX - drag.startX), Math.abs(drag.lastY - drag.startY)) < DRAG_THRESHOLD) return;
        beginDrag(drag);
        if (!drag.started) return;
      }
      event.preventDefault?.(); positionGhost(drag);
      updateTarget(drag, drag.lastX); updateEdgeScroll(drag, drag.lastX);
    };
    const onPointerEnd = (event, abort) => {
      const drag = dragFor(event);
      if (!drag) return;
      if (!abort) { drag.lastX = coordinate(event.clientX); drag.lastY = coordinate(event.clientY); }
      if (!drag.started || abort) return finishDrag(drag, 'cancel');
      event.preventDefault?.(); finishDrag(drag, 'commit'); };
    const onPointerUp = (event) => onPointerEnd(event, false);
    const onTabClick = (tab, event) => {
      if (!event) return;
      if (store.suppressClick) { store.suppressClick = false; halt(event); return; }
      if (!isControlNode(event.target)) activateTab(tab, true); };
    const onTabKeyDown = (tab, event) => {
      if (!event || event.defaultPrevented || event.nativeEvent?.isComposing === true) return;
      // Keyboard activation never follows a pointer drag; clear stale suppression
      // so a later Enter/Space on the close button is not swallowed.
      store.suppressClick = false;
      if (isControlNode(event.target)) return;
      const latest = store.latest, key = event.key, current = latest.tabs, index = current.findIndex((item) => item.id === tab.id);
      if (key === 'F2' && canEditTab(tab, latest.canEdit, latest.onEdit)) { event.preventDefault?.(); latest.onEdit(tab.id); return; }
      if (index < 0) return;
      if (event.altKey && (key === 'ArrowLeft' || key === 'ArrowRight') && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        const target = key === 'ArrowLeft' ? index - 1 : index + 1;
        if (target >= 0 && target < current.length && typeof latest.onMove === 'function') { event.preventDefault?.(); applyMove(tab.id, target, true); focusNode(store.bodies.get(tab.id)); }
        return;
      }
      if (event.ctrlKey || event.metaKey) return;
      const count = current.length, targetIndex = key === 'ArrowLeft' ? (index - 1 + count) % count : key === 'ArrowRight' ? (index + 1) % count
        : key === 'Home' ? 0 : key === 'End' ? count - 1 : -1;
      if (targetIndex >= 0) { event.preventDefault?.(); activateTab(current[targetIndex]); }
      else if (key === 'Enter' || key === ' ' || key === 'Spacebar') { event.preventDefault?.(); activateTab(tab, true); }
      else if ((key === 'Delete' || key === 'Backspace') && isClosable(tab) && typeof latest.onClose === 'function') { event.preventDefault?.(); latest.onClose(tab.id); }
    };
    const statusFor = (tab) => {
      const provider = store.latest.getStatus, status = typeof provider === 'function' ? attempt(() => provider(tab)) : null;
      if (!status || typeof status !== 'object' || status.source !== 'ssh') return null;
      const alias = typeof status.alias === 'string' ? status.alias.trim() : '';
      // Without a connection name there is nothing to order the dot against;
      // fall back to the plain title instead of an unlabelled indicator.
      return alias ? { alias, connected: status.connected === true } : null;
    };
    const domIdsFor = (tab) => {
      const encoded = encodeId(tab?.id ?? ''), resolver = store.latest.ids;
      const custom = typeof resolver === 'function' ? attempt(() => resolver(tab)) : null, pick = (value, fallback) => (isText(value) ? value : fallback);
      return { tab: pick(custom?.tab, `${prefix}-${encoded}`), panel: pick(custom?.panel, `${prefix}-panel-${encoded}`) }; };
    const tabContentNodes = (tab, status, appearance) => {
      const marker = markerColor(appearance);
      return [marker ? span('marker', { 'data-color': marker, 'aria-hidden': 'true' }) : null,
        status ? span('dot', { 'data-connected': status.connected ? 'true' : 'false', 'aria-hidden': 'true' }) : null,
        status ? span('sr-only', { key: 'state' }, status.connected ? copy.connected : copy.disconnected) : null,
        status?.alias ? span('alias', {}, status.alias) : null, span('title', {}, tabTitle(tab, appearance))];
    };
    // A tab menu is supplied by the host: this component owns placement,
    // keyboard movement and dismissal, never the meaning of an item.
    const menuItemsFor = (tab) => {
      const source = store.latest.menu, value = source && typeof source.items === 'function' ? attempt(() => source.items(tab), []) : [];
      return (Array.isArray(value) ? value : []).filter((item) => item && isText(item.id) && isText(item.label))
        .map((item) => ({ id: item.id, label: item.label, disabled: item.disabled === true })); };
    const openTabMenu = (tab, event) => {
      const items = menuItemsFor(tab);
      if (!items.length) return;
      event?.preventDefault?.(); event?.stopPropagation?.();
      const rect = measureRect(store.shells.get(tab.id));
      store.menuFocus = store.bodies.get(tab.id) ?? store.shells.get(tab.id) ?? null;
      if (store.mounted) setMenu({ tabId: tab.id, x: coordinate(event?.clientX) || (rect ? rect.left + 12 : 0), y: coordinate(event?.clientY) || (rect ? rect.bottom : 0),
        items, index: Math.max(0, items.findIndex((item) => !item.disabled)) });
    };
    const closeTabMenu = (restoreFocus) => {
      if (store.mounted) setMenu(null);
      if (restoreFocus) try { store.menuFocus?.focus?.({ preventScroll: true }); } catch { /* Focus restoration is best effort. */ } };
    const chooseMenuItem = (item) => {
      if (!menu || !item || item.disabled) return;
      const tabId = menu.tabId;
      closeTabMenu(false);
      try { store.latest.menu?.onSelect?.(tabId, item.id); } catch { /* The host reports its own failures. */ } };
    const moveMenuIndex = (step) => {
      if (!menu) return;
      const count = menu.items.length;
      for (let probe = 0, index = menu.index; probe < count; probe += 1) {
        index = (index + step + count) % count;
        if (!menu.items[index].disabled) return setMenu({ ...menu, index });
      }
    };
    const onMenuKeyDown = (event) => {
      if (!menu) return;
      const key = event?.key;
      if (key !== 'Tab' && !MENU_KEYS.includes(key)) return;
      event?.preventDefault?.();
      if (key === 'Escape') { event?.stopPropagation?.(); return closeTabMenu(true); }
      if (key === 'Tab') return closeTabMenu(true);
      event?.stopPropagation?.();
      if (key === 'ArrowDown' || key === 'ArrowUp') return moveMenuIndex(key === 'ArrowDown' ? 1 : -1);
      if (key === 'Home' || key === 'End') {
        const enabled = menu.items.map((item, index) => (item.disabled ? -1 : index)).filter((index) => index >= 0);
        const next = key === 'Home' ? enabled[0] : enabled[enabled.length - 1];
        return next !== undefined ? setMenu({ ...menu, index: next }) : undefined;
      }
      chooseMenuItem(menu.items[menu.index]);
    };
    // The menu is placed once, then clamped to the window and focused on the
    // active item. Later index changes only move focus.
    useLayout(() => {
      if (!menu) return;
      const node = store.menuNode, rect = measureRect(node), winW = coordinate(win?.innerWidth), winH = coordinate(win?.innerHeight);
      let left = menu.x, top = menu.y;
      if (rect) {
        if (winW > 0 && left + rect.width > winW - 4) left = Math.max(4, winW - rect.width - 4);
        if (winH > 0 && top + rect.height > winH - 4) top = Math.max(4, winH - rect.height - 4);
        if (node?.style) { node.style.left = left + 'px'; node.style.top = top + 'px'; }
      }
      try { store.menuItems.get(menu.index)?.focus?.({ preventScroll: true }); } catch { /* Keyboard users can still tab in. */ }
    }, [menu]);
    useEffect(() => {
      if (!menu) return undefined;
      const onPointer = (event) => {
        const node = store.menuNode, target = event?.target;
        if (node && target && typeof node.contains === 'function' && node.contains(target)) return;
        closeTabMenu(false);
      };
      const dismiss = () => closeTabMenu(false);
      const listeners = [[doc, 'pointerdown', onPointer, true], [win, 'resize', dismiss], [win, 'blur', dismiss], [doc, 'scroll', dismiss, true]];
      const toggle = (on) => listeners.forEach(([target, type, listener, capture]) => { try { target?.[on ? 'addEventListener' : 'removeEventListener']?.(type, listener, capture); } catch { /* Best effort. */ } });
      toggle(true);
      return () => toggle(false);
    }, [menu]);
    // A menu for a tab that has just been closed is stale.
    useEffect(() => {
      if (menu && !list.some((tab) => tab.id === menu.tabId)) setMenu(null);
    }, [menu, list]);
    // Edit and close share the same icon-button behaviour without leaking clicks
    // into tab selection.
    const actionButton = (tab, kind, title, activate) => {
      const label = kind === 'edit' ? copy.edit : copy.close;
      return h('button', {
        key: kind, type: 'button', className: `ct-${kind}`, [`data-chrome-tab-${kind}`]: String(tab.id),
        'aria-label': `${label} ${title}`, title: label, onPointerDown: (event) => event?.stopPropagation?.(),
        onClick: (event) => {
          halt(event);
          // A click that follows a drag is the release of that gesture, never a
          // close request, even if the pointer happens to rest on this button.
          if (store.suppressClick) { store.suppressClick = false; return; }
          activate();
        },
      }, kind === 'edit' ? '✎' : '×');
    };
    const renderTab = (tab) => {
      const selected = tab.id === activeId, tabbable = tab.id === tabbableId, closable = isClosable(tab), editable = canEditTab(tab, canEdit, onEdit);
      const appearance = appearanceOf(tab, getAppearance), status = statusFor(tab), title = tabTitle(tab, appearance), domIds = domIdsFor(tab), marker = markerColor(appearance);
      const shortcuts = [closable ? 'Delete' : null, editable ? 'F2' : null, typeof onMove === 'function' ? 'Alt+ArrowLeft Alt+ArrowRight' : null].filter(Boolean).join(' ');
      const props = {
        key: tab.id, role: 'presentation', className: 'ct-tab', title: status && status.alias ? `${status.alias} · ${title}` : title,
        'data-chrome-tab': String(tab.id), 'data-active': selected ? 'true' : undefined, 'data-dragging': draggingId === tab.id ? 'true' : undefined,
        'data-closable': closable ? 'true' : undefined, 'data-editable': editable ? 'true' : undefined, 'data-custom-title': isText(appearance?.name) ? 'true' : undefined,
        'data-appearance-color': marker ?? undefined, 'data-kind': typeof tab.kind === 'string' ? tab.kind : undefined, ref: mapRef(store.shells, tab.id),
        onPointerDown: (event) => onPointerDown(tab, event), onLostPointerCapture: (event) => onPointerEnd(event, true),
        onClick: (event) => onTabClick(tab, event), onContextMenu: (event) => openTabMenu(tab, event), onKeyDown: (event) => onTabKeyDown(tab, event),
        onDoubleClick: (event) => { if (editable && !store.suppressClick && !isControlNode(event?.target)) store.latest.onEdit(tab.id); },
      };
      return h('div', props,
        h('div', { className: 'ct-tab-body', role: 'tab', id: domIds.tab, 'aria-controls': domIds.panel,
          'aria-selected': selected ? 'true' : 'false', 'aria-keyshortcuts': shortcuts || undefined,
          tabIndex: tabbable ? 0 : -1, 'data-chrome-tab-body': String(tab.id), ref: mapRef(store.bodies, tab.id),
        }, tabContentNodes(tab, status, appearance)),
        editable ? actionButton(tab, 'edit', title, () => store.latest.onEdit(tab.id)) : null,
        closable ? actionButton(tab, 'close', title, () => { if (typeof onClose === 'function') onClose(tab.id); }) : null);
    };
    // The copy carries the tab's content but none of its interaction or identity:
    // no tab role, no tab id, no close button and no pointer events.
    const renderGhost = () => {
      const drag = store.drag;
      if (!drag || !drag.started || drag.ended || !(drag.rect?.width > 0) || !(drag.rect?.height > 0)) return null;
      const tab = store.latest.tabs.find((item) => item.id === drag.id);
      if (!tab) return null;
      return h('div', { key: 'ghost', className: 'ct-ghost', 'data-chrome-tab-ghost': String(tab.id), 'aria-hidden': 'true', ref: (node) => { store.ghost = node; },
        style: { width: `${drag.rect.width}px`, height: `${drag.rect.height}px`, transform: ghostTransform(drag), WebkitAppRegion: 'no-drag' },
      }, h('div', { className: 'ct-tab-body' }, tabContentNodes(tab, statusFor(tab), appearanceOf(tab, store.latest.getAppearance)))); };
    const ghost = renderGhost();
    const menuView = menu ? h('div', {
      key: 'menu', className: 'ct-menu', role: 'menu', 'aria-label': copy.tabMenu,
      'data-chrome-tab-menu': '', 'data-menu-tab': String(menu.tabId), ref: (node) => { store.menuNode = node; },
      style: { left: `${menu.x}px`, top: `${menu.y}px`, WebkitAppRegion: 'no-drag' },
      onKeyDown: onMenuKeyDown, onPointerDown: (event) => event?.stopPropagation?.(),
      onContextMenu: (event) => event?.preventDefault?.(),
    }, menu.items.map((item, index) => h('button', {
      key: item.id, type: 'button', role: 'menuitem', className: 'ct-menu-item',
      'data-menu-item': item.id, 'data-menu-index': String(index),
      'aria-disabled': item.disabled ? 'true' : undefined, disabled: item.disabled === true,
      tabIndex: index === menu.index ? 0 : -1, ref: mapRef(store.menuItems, index),
      onMouseEnter: () => { if (!item.disabled && menu && menu.index !== index) setMenu((value) => (value ? { ...value, index } : value)); },
      onClick: (event) => { halt(event); chooseMenuItem(item); },
    }, item.label))) : null;
    return h('div', { className: typeof className === 'string' && className.trim() ? `ct-root ${className.trim()}` : 'ct-root',
      'data-chrome-tabs': '', 'data-dragging': draggingId != null ? 'true' : undefined, ref: (node) => { store.root = node; } },
    h('div', {
      className: 'ct-tabs',
      // The space above tabs is a window drag region; individual tabs opt out.
      style: { WebkitAppRegion: dragRegion === false ? 'no-drag' : 'drag' },
      role: 'tablist', 'aria-label': copy.tablist, 'aria-orientation': 'horizontal', 'data-chrome-tablist': '',
      ref: (node) => { store.scroller = node; },
      onPointerMove, onPointerUp, onPointerCancel: (event) => onPointerEnd(event, true),
      onLostPointerCapture: (event) => onPointerEnd(event, true),
    }, list.map(renderTab)),
    ghost, menuView,
    typeof onAdd === 'function' ? h('button', { type: 'button', className: 'ct-add', 'data-chrome-tab-add': '', 'aria-label': copy.newTab, title: copy.newTab,
      onClick: (event) => { event?.stopPropagation?.(); onAdd(); } }, '+') : null,
    dragRegion === false ? null : h('div', { className: 'ct-blank', 'data-window-drag': '', style: { WebkitAppRegion: 'drag' }, 'aria-hidden': 'true' }),
    h('span', { className: 'ct-sr-only', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true', 'data-chrome-tab-status': '' }, announcement));
  }

  return { ChromeTabStrip, css };
}

export const css = [
  '.ct-root{', '--ct-height:48px;', '--ct-tab-height:36px;',
  '--ct-tab-min-width:88px;', '--ct-tab-max-width:360px;', '--ct-gap:2px;',
  '--ct-inline-padding:8px;', '--ct-font-size:13px;', '--ct-font-size-compact:12px;',
  '--ct-radius:var(--dsw-radius-md, 8px);', '--ct-radius-sm:var(--dsw-radius-sm, 6px);', '--ct-bar-bg:var(--dsw-specific-sidebar-fill, var(--dsw-alias-bg-base));',
  '--ct-tab-active-bg:var(--dsw-alias-bg-base);', '--ct-fg:var(--dsw-alias-label-primary);', '--ct-fg-muted:var(--dsw-alias-label-secondary);',
  '--ct-fg-faint:var(--dsw-alias-label-tertiary);', '--ct-focus-ring:var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));', '--ct-focus-width:var(--dsw-focus-ring-width, 2px);',
  '--ct-dot-size:8px;', '--ct-dot-on:var(--dsw-alias-state-success-primary, var(--dsw-alias-brand-primary));', '--ct-dot-off:var(--dsw-alias-state-idle-primary, var(--dsw-alias-label-tertiary));',
  '--ct-hover-bg:color-mix(in srgb, var(--ct-fg) 7%, transparent);', '--ct-press-bg:color-mix(in srgb, var(--ct-fg) 12%, transparent);', '--ct-veil:color-mix(in srgb, var(--ct-fg) 14%, transparent);',
  '--ct-ghost-bg:var(--ct-tab-active-bg);', '--ct-ghost-shadow:var(--dsw-shadow-lv2, 0 12px 28px color-mix(in srgb, var(--ct-fg) 18%, transparent));', '--ct-menu-bg:var(--dsw-alias-bg-elevated, var(--ct-tab-active-bg));',
  'box-sizing:border-box;display:flex;align-items:stretch;gap:2px;height:var(--ct-height);min-width:0;max-width:100%;padding:0 var(--ct-inline-padding);background:var(--ct-bar-bg);color:var(--ct-fg-muted);font-family:inherit;font-size:var(--ct-font-size);line-height:1;user-select:none;-webkit-user-select:none;position:relative;', '}', '.ct-tabs{display:flex;align-items:flex-end;gap:var(--ct-gap);flex:0 1 auto;min-width:0;height:100%;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;overscroll-behavior-x:contain;touch-action:pan-x;-webkit-app-region:no-drag}',
  '.ct-tabs::-webkit-scrollbar{display:none;width:0;height:0}', '.ct-tab{position:relative;display:flex;align-items:center;flex:1 1 auto;min-width:var(--ct-tab-min-width);max-width:var(--ct-tab-max-width);height:var(--ct-tab-height);padding:0 4px 0 10px;box-sizing:border-box;border-radius:var(--ct-radius) var(--ct-radius) 0 0;background:transparent;color:var(--ct-fg-muted);cursor:default;touch-action:none;-webkit-app-region:no-drag}', '.ct-tab:not([data-active=true]):hover,.ct-tab:not([data-active=true]):focus-within{background:var(--ct-hover-bg)}',
  '.ct-tab[data-active=true]{background:var(--ct-tab-active-bg);color:var(--ct-fg)}', '.ct-tab[data-dragging=true]{opacity:.45;background:var(--ct-hover-bg);box-shadow:inset 0 0 0 1px var(--ct-veil)}', '.ct-tab[data-dragging=true] .ct-close{opacity:0;pointer-events:none}',
  '.ct-root[data-dragging=true]{cursor:grabbing}', '.ct-root[data-dragging=true] .ct-tab{cursor:grabbing}', '.ct-ghost{position:absolute;left:0;top:0;z-index:40;display:flex;align-items:center;box-sizing:border-box;padding:0 4px 0 10px;border-radius:var(--ct-radius) var(--ct-radius) 0 0;background:var(--ct-ghost-bg);color:var(--ct-fg);box-shadow:var(--ct-ghost-shadow),0 0 0 1px var(--ct-veil);pointer-events:none;will-change:transform;transform-origin:50% 0;overflow:hidden;-webkit-app-region:no-drag}',
  '.ct-tab-body{display:flex;align-items:center;gap:6px;flex:1 1 auto;min-width:0;height:100%;padding:0;border:0;border-radius:var(--ct-radius-sm);background:transparent;color:inherit;font:inherit;cursor:inherit;outline:none}', '.ct-tab-body:focus-visible{outline:var(--ct-focus-width) solid var(--ct-focus-ring);outline-offset:-2px}', '.ct-title{min-width:0;flex:1 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
  '.ct-alias{flex:0 1 auto;min-width:0;max-width:60%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ct-fg-faint);font-size:var(--ct-font-size-compact)}', '.ct-marker{flex:none;width:3px;height:14px;border-radius:2px;background:var(--dsw-alias-state-idle-primary)}', '.ct-marker[data-color=blue]{background:var(--dsw-alias-state-business-primary)}',
  '.ct-marker[data-color=green]{background:var(--dsw-alias-state-success-primary)}', '.ct-marker[data-color=amber]{background:var(--dsw-alias-state-warn-primary)}', '.ct-marker[data-color=red]{background:var(--dsw-alias-state-error-primary)}',
  '.ct-marker[data-color=gray]{background:var(--dsw-alias-state-idle-primary)}', '.ct-dot{flex:none;width:var(--ct-dot-size);height:var(--ct-dot-size);border-radius:50%;background:var(--ct-dot-off);box-shadow:0 0 0 1px var(--ct-veil)}', '.ct-dot[data-connected=true]{background:var(--ct-dot-on)}',
  '.ct-edit{flex:none;display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;margin-left:2px;padding:0;border:0;border-radius:50%;background:transparent;color:var(--ct-fg-faint);font-family:inherit;font-size:12px;line-height:1;cursor:pointer;opacity:0;pointer-events:none}', '.ct-tab:hover .ct-edit,.ct-tab:focus-within .ct-edit,.ct-tab[data-active=true] .ct-edit{opacity:1;pointer-events:auto}', '.ct-edit:hover{background:var(--ct-hover-bg);color:var(--ct-fg)}',
  '.ct-edit:active{background:var(--ct-press-bg)}', '.ct-edit:focus-visible{opacity:1;pointer-events:auto;outline:var(--ct-focus-width) solid var(--ct-focus-ring);outline-offset:0}', '.ct-close{flex:none;display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;margin-left:2px;padding:0;border:0;border-radius:50%;background:transparent;color:var(--ct-fg-faint);font-family:inherit;font-size:14px;line-height:1;cursor:pointer;opacity:0;pointer-events:none}',
  '.ct-tab:hover .ct-close,.ct-tab:focus-within .ct-close,.ct-tab[data-active=true] .ct-close{opacity:1;pointer-events:auto}', '.ct-close:hover{background:var(--ct-hover-bg);color:var(--ct-fg)}', '.ct-close:active{background:var(--ct-press-bg)}',
  '.ct-close:focus-visible{opacity:1;pointer-events:auto;outline:var(--ct-focus-width) solid var(--ct-focus-ring);outline-offset:0}', '.ct-add{flex:none;display:inline-flex;align-items:center;justify-content:center;align-self:center;width:24px;height:24px;margin:0 2px;padding:0;border:0;border-radius:50%;background:transparent;color:var(--ct-fg-muted);font-family:inherit;font-size:16px;line-height:1;cursor:pointer;-webkit-app-region:no-drag}', '.ct-add:hover{background:var(--ct-hover-bg);color:var(--ct-fg)}',
  '.ct-add:active{background:var(--ct-press-bg)}', '.ct-add:focus-visible{outline:var(--ct-focus-width) solid var(--ct-focus-ring);outline-offset:0}', '.ct-menu{position:fixed;z-index:60;display:flex;flex-direction:column;min-width:168px;max-width:280px;padding:4px;box-sizing:border-box;border-radius:var(--ct-radius);background:var(--ct-menu-bg);color:var(--ct-fg);box-shadow:var(--ct-ghost-shadow),0 0 0 1px var(--ct-veil);font-family:inherit;font-size:var(--ct-font-size);line-height:1.4;-webkit-app-region:no-drag}',
  '.ct-menu-item{display:block;width:100%;box-sizing:border-box;padding:6px 10px;border:0;border-radius:var(--ct-radius-sm);background:transparent;color:inherit;font:inherit;text-align:left;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer}', '.ct-menu-item:hover:not(:disabled),.ct-menu-item:focus:not(:disabled){background:var(--ct-hover-bg);color:var(--ct-fg);outline:none}', '.ct-menu-item:active:not(:disabled){background:var(--ct-press-bg)}',
  '.ct-menu-item:disabled{opacity:.45;cursor:default}', '.ct-blank{flex:1 1 auto;min-width:8px;align-self:stretch;-webkit-app-region:drag}', '.ct-sr-only{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip-path:inset(50%);white-space:nowrap;border:0}',
  '@keyframes ct-ghost-in{from{opacity:0}to{opacity:1}}', '@media(prefers-reduced-motion:no-preference){.ct-tab,.ct-close,.ct-edit,.ct-add{transition:background-color 120ms ease,color 120ms ease,opacity 120ms ease,box-shadow 120ms ease}.ct-ghost{animation:ct-ghost-in 90ms ease-out}}', '@media(prefers-reduced-motion:reduce){.ct-tab,.ct-close,.ct-edit,.ct-add,.ct-ghost{transition:none!important;animation:none!important}}',
  '@media(max-width:640px){.ct-root{--ct-tab-min-width:72px;--ct-tab-max-width:240px;--ct-font-size:12px;--ct-font-size-compact:11px;--ct-inline-padding:6px}.ct-alias{max-width:50%}}',
].join('\n');
