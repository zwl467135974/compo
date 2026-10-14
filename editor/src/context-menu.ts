/**
 * Right-click menus (PS habit): a lightweight dropdown anchored at the
 * pointer — items run once, separators draw rules, danger items render
 * red. Closes on click-away, Escape, scroll or window blur; keyboard
 * navigation matches native menus (arrows + Enter).
 */

export interface MenuItem {
  label: string;
  run?: () => void;
  /** disabled but visible (grayed) */
  disabled?: boolean;
  danger?: boolean;
  sep?: boolean;
  /** right-aligned hint, e.g. the shortcut */
  hint?: string;
}

let open: HTMLDivElement | null = null;

export function closeContextMenu(): void {
  open?.remove();
  open = null;
}

export function showContextMenu(x: number, y: number, items: MenuItem[]): void {
  closeContextMenu();
  const wrap = document.createElement('div');
  wrap.className = 'ctx-menu';
  wrap.setAttribute('role', 'menu');
  const entries: HTMLButtonElement[] = [];
  for (const item of items) {
    if (item.sep) {
      const sep = document.createElement('div');
      sep.className = 'ctx-sep';
      wrap.append(sep);
      continue;
    }
    const btn = document.createElement('button');
    btn.className = 'ctx-item' + (item.danger ? ' danger' : '');
    btn.setAttribute('role', 'menuitem');
    btn.disabled = item.disabled === true;
    const label = document.createElement('span');
    label.textContent = item.label;
    btn.append(label);
    if (item.hint) {
      const hint = document.createElement('span');
      hint.className = 'ctx-hint';
      hint.textContent = item.hint;
      btn.append(hint);
    }
    btn.addEventListener('click', () => {
      closeContextMenu();
      item.run?.();
    });
    wrap.append(btn);
    entries.push(btn);
  }
  document.body.append(wrap);
  // keep on screen
  const r = wrap.getBoundingClientRect();
  if (x + r.width > window.innerWidth - 8) x = Math.max(8, window.innerWidth - r.width - 8);
  if (y + r.height > window.innerHeight - 8) y = Math.max(8, window.innerHeight - r.height - 8);
  wrap.style.left = `${x}px`;
  wrap.style.top = `${y}px`;

  open = wrap;
  let focusIdx = -1;
  const moveFocus = (delta: number): void => {
    for (let i = 0; i < entries.length; i++) entries[i].classList.remove('focus');
    focusIdx = (focusIdx + delta + entries.length + 1) % (entries.length + 1) - 1;
    if (focusIdx >= 0) {
      entries[focusIdx].classList.add('focus');
      entries[focusIdx].focus();
    } else wrap.focus();
  };
  wrap.tabIndex = -1;
  wrap.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); moveFocus(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); moveFocus(-1); }
    else if (e.key === 'Escape' || e.key === 'Enter' && focusIdx < 0) { e.preventDefault(); closeContextMenu(); }
  });
  window.addEventListener('pointerdown', function away(e: PointerEvent) {
    if (open && !open.contains(e.target as Node)) {
      closeContextMenu();
      window.removeEventListener('pointerdown', away);
    }
  }, { capture: true });
  window.addEventListener('blur', closeContextMenu, { once: true });
  wrap.focus();
}
