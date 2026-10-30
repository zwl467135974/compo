/**
 * In-app help — the manual's third projection.
 *
 * The pages are the same Markdown the docs ship: bundled at build time with
 * ?raw, parsed for frontmatter at runtime, rendered with a deliberately small
 * Markdown subset (headings, lists, tables, fenced code, bold, inline code,
 * links). No dependency, no separate content pipeline — editing a page under
 * docs/manual/zh-CN/ is what changes the help panel.
 */

const RAW_CAPS = import.meta.glob('../../docs/manual/zh-CN/capabilities/*.md', {
  eager: true,
  query: '?raw',
  import: 'default',
}) as Record<string, string>;
const RAW_TASKS = import.meta.glob('../../docs/manual/zh-CN/tasks/*.md', {
  eager: true,
  query: '?raw',
  import: 'default',
}) as Record<string, string>;

interface HelpPage {
  id: string;
  title: string;
  kind: string;
  family: string;
  status: string;
  body: string;
}

const FAMILY_LABEL: Record<string, string> = {
  basics: '基础操作',
  'selection-mask': '选择与蒙版',
  'layers-blend': '图层与混合',
  'tone-color': '影调与色彩',
  retouch: '修图与修复',
  'draw-type': '绘制与文字',
  filters: '滤镜与特效',
  files: '文件与导入',
  batch: '批量与 agent',
};

function parse(text: string): HelpPage {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  const meta: Record<string, string> = {};
  if (m) {
    for (const line of m[1].split(/\r?\n/)) {
      const i = line.indexOf(':');
      if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
  }
  const body = m ? text.slice(m[0].length) : text;
  const title = body.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? meta.id ?? '未命名';
  return {
    id: meta.id ?? title,
    title,
    kind: meta.kind ?? 'capability',
    family: meta.family ?? 'batch',
    status: meta.status ?? 'done',
    body,
  };
}

const PAGES: HelpPage[] = [...Object.values(RAW_CAPS), ...Object.values(RAW_TASKS)]
  .map(parse)
  .filter((p) => p.status === 'done');

const BY_ID = new Map(PAGES.map((p) => [p.id, p]));

// ---------------------------------------------------------------- markdown
const esc = (s: string): string =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

function inline(s: string): string {
  let out = esc(s);
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  out = out.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, text: string, href: string) => {
    if (/^https?:/i.test(href)) return `<a href="${href}" target="_blank" rel="noopener">${text}</a>`;
    return `<a href="#" data-help="${esc(href.replace(/^#/, ''))}">${text}</a>`;
  });
  return out;
}

function renderMarkdown(md: string): string {
  const lines = md.split(/\r?\n/);
  const out: string[] = [];
  let i = 0;
  let list: 'ul' | 'ol' | null = null;
  let para: string[] = [];

  const flushPara = (): void => {
    if (para.length) {
      out.push(`<p>${inline(para.join(' '))}</p>`);
      para = [];
    }
  };
  const closeList = (): void => {
    if (list) {
      out.push(`</${list}>`);
      list = null;
    }
  };

  while (i < lines.length) {
    const line = lines[i];

    if (line.startsWith('```')) {
      flushPara();
      closeList();
      const code: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith('```')) code.push(lines[i++]);
      i++;
      out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`);
      continue;
    }

    if (/^\|/.test(line) && i + 1 < lines.length && /^\|[\s:|-]+\|?$/.test(lines[i + 1].trim())) {
      flushPara();
      closeList();
      const rows: string[][] = [];
      const cells = (l: string): string[] => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      rows.push(cells(line));
      i += 2;
      while (i < lines.length && /^\|/.test(lines[i])) rows.push(cells(lines[i++]));
      const head = rows.shift() ?? [];
      out.push('<table><thead><tr>' + head.map((c) => `<th>${inline(c)}</th>`).join('') + '</tr></thead><tbody>');
      for (const r of rows) out.push('<tr>' + r.map((c) => `<td>${inline(c)}</td>`).join('') + '</tr>');
      out.push('</tbody></table>');
      continue;
    }

    const h = line.match(/^(#{1,3})\s+(.+)$/);
    if (h) {
      flushPara();
      closeList();
      const level = h[1].length;
      out.push(`<h${level}>${inline(h[2])}</h${level}>`);
      i++;
      continue;
    }

    if (/^---+$/.test(line.trim())) {
      flushPara();
      closeList();
      out.push('<hr>');
      i++;
      continue;
    }

    const ul = line.match(/^\s*[-*]\s+(.*)$/);
    const ol = line.match(/^\s*\d+\.\s+(.*)$/);
    if (ul || ol) {
      flushPara();
      const want: 'ul' | 'ol' = ul ? 'ul' : 'ol';
      if (list !== want) {
        closeList();
        out.push(`<${want}>`);
        list = want;
      }
      out.push(`<li>${inline((ul ?? ol)![1])}</li>`);
      i++;
      continue;
    }

    if (!line.trim()) {
      flushPara();
      closeList();
      i++;
      continue;
    }

    closeList();
    para.push(line.trim());
    i++;
  }
  flushPara();
  closeList();
  return out.join('\n');
}

// ---------------------------------------------------------------- panel
let wrap: HTMLElement | null = null;
let contentEl: HTMLElement | null = null;
let navEl: HTMLElement | null = null;
let searchEl: HTMLInputElement | null = null;

function navGroups(filter: string): string {
  const q = filter.trim().toLowerCase();
  const match = (p: HelpPage): boolean =>
    !q ||
    p.title.toLowerCase().includes(q) ||
    p.id.toLowerCase().includes(q) ||
    p.body.toLowerCase().includes(q);

  const groups: Array<{ key: string; label: string; pages: HelpPage[] }> = [];
  const caps = PAGES.filter((p) => p.kind === 'capability' && match(p));
  for (const [key, label] of Object.entries(FAMILY_LABEL)) {
    const pages = caps.filter((p) => p.family === key).sort((a, b) => a.title.localeCompare(b.title, 'zh-Hans-CN'));
    if (pages.length) groups.push({ key, label, pages });
  }
  const tasks = PAGES.filter((p) => p.kind === 'task' && match(p)).sort((a, b) => a.title.localeCompare(b.title, 'zh-Hans-CN'));
  if (tasks.length) groups.push({ key: 'tasks', label: '任务配方', pages: tasks });

  if (!groups.length) return '<div class="help-empty">没有匹配的页面</div>';
  return groups
    .map(
      (g) =>
        `<div class="help-nav-group"><div class="help-nav-label">${g.label}</div>` +
        g.pages.map((p) => `<button class="help-nav-item" data-help="${p.id}">${esc(p.title)}</button>`).join('') +
        '</div>',
    )
    .join('');
}

function showPage(id: string): void {
  const page = BY_ID.get(id) ?? PAGES[0];
  if (!page || !contentEl) return;
  contentEl.innerHTML = renderMarkdown(page.body);
  contentEl.scrollTop = 0;
  for (const el of navEl?.querySelectorAll<HTMLElement>('.help-nav-item') ?? []) {
    el.classList.toggle('active', el.dataset.help === page.id);
  }
}

export function openHelp(id?: string): void {
  if (wrap) {
    if (id) showPage(id);
    return;
  }
  wrap = document.createElement('div');
  wrap.className = 'help-wrap';
  wrap.innerHTML = `
    <div class="help-panel">
      <div class="help-head">
        <span>操作手册</span>
        <input class="help-search" placeholder="搜索功能或任务…" />
        <button class="help-close" title="关闭 (Esc)">×</button>
      </div>
      <div class="help-body">
        <nav class="help-nav"></nav>
        <article class="help-content"></article>
      </div>
    </div>`;
  document.body.append(wrap);

  navEl = wrap.querySelector('.help-nav');
  contentEl = wrap.querySelector('.help-content');
  searchEl = wrap.querySelector('.help-search');
  if (navEl) navEl.innerHTML = navGroups('');

  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') close();
  };
  const close = (): void => {
    window.removeEventListener('keydown', onKey);
    wrap?.remove();
    wrap = null;
    navEl = null;
    contentEl = null;
    searchEl = null;
  };
  window.addEventListener('keydown', onKey);
  wrap.querySelector('.help-close')?.addEventListener('click', close);
  wrap.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t === wrap) close();
    const link = t.closest<HTMLElement>('[data-help]');
    if (link) {
      e.preventDefault();
      showPage(link.dataset.help!);
    }
  });
  searchEl?.addEventListener('input', () => {
    if (navEl) navEl.innerHTML = navGroups(searchEl!.value);
    navEl?.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  });

  showPage(id ?? 'cut-subject');
  if (id) {
    // scroll the active entry into view in the sidebar
    navEl?.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  }
  searchEl?.focus();
}

window.addEventListener('keydown', (e) => {
  if (e.key === 'F1') {
    e.preventDefault();
    openHelp();
  }
});

const deepLink = new URLSearchParams(location.search).get('help');
if (deepLink) setTimeout(() => openHelp(deepLink), 0);
