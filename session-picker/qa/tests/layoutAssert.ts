import type { Page } from '@playwright/test';

/**
 * Reusable layout checks. Every screen (form, results, chat, import) calls assertLayout(page) and gets the same verdict.
 * Returns a list of human readable problems; empty means the layout is sound.
 *  - regions: top-level blocks (header, side panel, main, footer) must not overlap each other
 *  - clipped: elements that scroll or hide overflow while their content is larger (opt out with data-allow-scroll)
 *  - hscroll: the document must not scroll sideways
 *  - covered: a visible control must not be hidden under another element (e.g. a sticky panel over the footer)
 */
export const DEFAULT_REGIONS = ['.top', '.side', '.main', '.foot', '.workspace', '.chat-panel'];

export async function layoutProblems(page: Page, regions: string[] = DEFAULT_REGIONS): Promise<string[]> {
  return page.evaluate((sels) => {
    const out: string[] = [];
    const name = (e: Element) => `${e.tagName.toLowerCase()}${e.id ? '#' + e.id : ''}${typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\s+/).join('.') : ''}`;
    const de = document.documentElement;
    if (de.scrollWidth - de.clientWidth > 1) out.push(`hscroll: document scrollWidth ${de.scrollWidth} > clientWidth ${de.clientWidth}`);

    const rects = sels.flatMap((s) => [...document.querySelectorAll(s)].filter((e) => (e as HTMLElement).offsetParent !== null || getComputedStyle(e).position === 'fixed').map((e) => ({ s, e, r: e.getBoundingClientRect() })));
    for (let i = 0; i < rects.length; i++)
      for (let j = i + 1; j < rects.length; j++) {
        if (rects[i].e.contains(rects[j].e) || rects[j].e.contains(rects[i].e)) continue; // nested regions are not siblings
        const a = rects[i].r, b = rects[j].r;
        const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (w > 1 && h > 1) out.push(`overlap: ${rects[i].s} and ${rects[j].s} share ${Math.round(w)}x${Math.round(h)}px`);
      }

    for (const e of document.body.querySelectorAll('*')) {
      if (e.closest('[data-allow-scroll]')) continue;
      const cs = getComputedStyle(e);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      const h = e as HTMLElement;
      if (h.clientWidth <= 1 && h.clientHeight <= 1) continue; // visually hidden helpers (sr-only)
      // A box that paints a border or background must hold its content: text spilling out of an input or card
      // with overflow visible draws over the next element (the bug the textarea had before its box could grow).
      const boxed = parseFloat(cs.borderTopWidth) > 0 || parseFloat(cs.borderBottomWidth) > 0 || !/rgba\(0, 0, 0, 0\)|transparent/.test(cs.backgroundColor);
      for (const [axis, o, sc, cl] of [['y', cs.overflowY, h.scrollHeight, h.clientHeight], ['x', cs.overflowX, h.scrollWidth, h.clientWidth]] as const) {
        if (cl <= 0 || sc - cl <= 1) continue;
        if (['hidden', 'auto', 'scroll', 'clip'].includes(o)) out.push(`clipped-${axis}: ${name(e)} content ${sc}px in ${cl}px (overflow ${o})`);
        else if (boxed && e !== document.body && e !== document.documentElement) out.push(`spill-${axis}: ${name(e)} content ${sc}px out of a ${cl}px box`);
      }
    }
    return out;
  }, regions);
}

/** Tab through the page. Each focused control must be inside the viewport and not covered by another element. */
export async function focusProblems(page: Page, max = 60): Promise<string[]> {
  const out: string[] = [];
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  for (let i = 0; i < max; i++) {
    await page.keyboard.press('Tab');
    const r = await page.evaluate(() => {
      const e = document.activeElement as HTMLElement | null;
      if (!e || e === document.body) return { end: true } as const;
      e.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const b = e.getBoundingClientRect();
      const vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
      const label = `${e.tagName.toLowerCase()}[${e.getAttribute('data-testid') ?? (e.textContent ?? '').trim().slice(0, 20)}]`;
      if (b.width === 0 || b.height === 0) return { label, bad: 'zero size' };
      if (b.left < -1 || b.top < -1 || b.right > vw + 1 || b.bottom > vh + 1) return { label, bad: `outside viewport ${Math.round(b.left)},${Math.round(b.top)},${Math.round(b.right)},${Math.round(b.bottom)} in ${vw}x${vh}` };
      const hit = document.elementFromPoint(Math.min(Math.max(b.left + b.width / 2, 0), vw - 1), Math.min(Math.max(b.top + b.height / 2, 0), vh - 1));
      if (hit && hit !== e && !e.contains(hit) && !hit.contains(e)) return { label, bad: `covered by ${hit.tagName.toLowerCase()}.${hit.className}` };
      return { label };
    });
    if ('end' in r) break;
    if (r.bad) out.push(`focus: ${r.label} ${r.bad}`);
  }
  return out;
}

export async function assertLayout(page: Page, regions?: string[]): Promise<string[]> {
  return [...(await layoutProblems(page, regions)), ...(await focusProblems(page))];
}
