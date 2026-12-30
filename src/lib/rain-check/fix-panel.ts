/** The fixes that the visitor tries: buttons on a finding, and the list of fixes with what each of them changed. */
import { NAMES, samePlace, SIZES, suits, type Added, type Fix, type FixKind } from './fixes.ts';
import type { Place } from './places.ts';
import { takenBy, type Finding } from './results.ts';
import type { Per } from './scale.ts';
import { sizeOf, tell, tellChange, tellExtent, tellFix } from './tell.ts';
import type { PartInfo, Vec } from './types.ts';
import type { Ways } from './water.worker.ts';

export interface Tried extends Fix {
  id: number;
  /** The finding that it is for, and that one in words. */
  key: string;
  title: string;
  where: string;
  /** All places that it was chosen for. It is fitted to those that it suits. */
  scope: readonly Place[];
  /** Fixes whose own parts it is fitted to. */
  on: readonly number[];
}

/** The model with fixes: which ones, what they came to, and what is found then. */
export interface With {
  fixes: readonly Tried[];
  added: Added;
  parts: readonly PartInfo[];
  ways: Pick<Ways, 'paths' | 'on'>;
  flow: Float64Array;
  findings: readonly Finding[];
}

interface Asks {
  /** The list has changed: the check has to run again. */
  changed(): void;
  /** The picture of the model without fixes, or with them. */
  turn(which: 'before' | 'after'): void;
  go(place: Place): void;
}

export type FixPanel = ReturnType<typeof fixPanel>;

export function fixPanel(root: HTMLElement, on: Asks) {
  const $ = <T extends HTMLElement = HTMLElement>(name: string) =>
    root.querySelector<T>(`[data-rc="${name}"]`)!;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    e.textContent = text;
    return e;
  };
  const button = (text: string, data: Record<string, string>, cls = 'rct__small') => {
    const b = el('button', cls, text);
    b.type = 'button';
    Object.assign(b.dataset, data);
    return b;
  };
  const group = (label: string, buttons: HTMLElement[]) => {
    const g = el('div', 'rct__choice no-print');
    g.setAttribute('role', 'group');
    g.setAttribute('aria-label', label);
    const l = el('span', 'label', label);
    l.setAttribute('aria-hidden', 'true');
    g.append(l, ...buttons);
    return g;
  };

  let wanted: readonly Tried[] = [];
  let made: With | null = null;
  let own = 0;
  let ids = 0;
  /** The fix that was changed last: the focus goes there when its answer has come. */
  let last = -1;
  /** Try a fix at all places of a finding, not only at the one on show. */
  let everywhere = true;

  const change = (next: readonly Tried[], id: number) => {
    wanted = next;
    last = id;
    on.changed();
  };
  /** Without the fixes that stand on the parts of this one: their edges won't be there any more. */
  const without = (id: number): Tried[] => {
    const gone = new Set([id]);
    for (const t of wanted) if (t.on.some((o) => gone.has(o))) gone.add(t.id);
    return wanted.filter((t) => !gone.has(t.id));
  };
  const fitted = (t: Omit<Tried, 'places'>): Tried => ({
    ...t,
    places: t.scope.filter((p) => suits(p).includes(t.kind)),
  });
  const kindsFor = (places: readonly Place[]) => [...new Set(places.flatMap(suits))];

  // ---- On a finding -------------------------------------------------------------------------------------------------
  /** Controls to try a fix on the finding that is open in the list, for the place on show. */
  const offer = (f: Finding, place: Place, parts: readonly PartInfo[]): HTMLElement | null => {
    const here = wanted.filter((t) => t.key === f.key && t.scope.some((p) => samePlace(p, place)));
    const trying = here.filter((t) => !made?.fixes.includes(t));
    if (trying.length) {
      const names = trying.map((t) => NAMES[t.kind].toLowerCase());
      const p = el('p', '', `Trying: ${names.join(', ')}.`);
      // Takes the focus from the button that it stands for, until the answer is there.
      p.tabIndex = -1;
      p.dataset.focus = `try-${trying.at(-1)!.kind}`;
      return p;
    }
    const kinds = suits(place).filter(
      (k) => k === 'outlet' || !here.some((t) => t.kind === k && t.places.length),
    );
    if (!kinds.length) return null;
    const box = el('div', 'rct__try no-print');
    const many = f.places.length;
    const g = group(
      'Try a fix',
      kinds.map((k) => {
        const b = button(NAMES[k], { try: k, focus: `try-${k}` }, 'btn');
        b.addEventListener('click', () => {
          const scope = everywhere ? f.places.map((p) => p.place) : [place];
          const told = tell(place, parts);
          const id = ++ids;
          const size = SIZES[k]?.[0];
          change(
            [
              ...wanted,
              fitted({
                id,
                kind: k,
                ...(size !== undefined && { size }),
                scope,
                key: f.key,
                title: told.title,
                where: scope.length > 1 ? `${told.where}, ${scope.length} places` : told.where,
                on: standsOn(scope),
              }),
            ],
            id,
          );
        });
        return b;
      }),
    );
    box.append(g);
    if (many > 1) {
      const l = el('label', 'rct__all');
      const c = el('input');
      c.type = 'checkbox';
      c.checked = everywhere;
      c.dataset.focus = 'everywhere';
      c.addEventListener('change', () => (everywhere = c.checked));
      l.append(c, `At all ${many} places`);
      box.append(l);
    }
    return box;
  };
  /** The fixes whose parts some places are on. */
  const standsOn = (places: readonly Place[]): number[] => {
    if (!made) return [];
    const { fixes, added } = made;
    const ours = new Set(places.map((p) => p.part - own).filter((p) => p >= 0));
    return fixes
      .filter((_, i) => {
        const [a, b] = added.sizes[i].parts;
        return [...ours].some((p) => p >= a && p < b);
      })
      .map((t) => t.id);
  };

  // ---- The list -----------------------------------------------------------------------------------------------------
  const row = (t: Tried, before: readonly Finding[], per: Per, taken: readonly number[]) => {
    const li = el('li', 'rct__fix');
    const name = el('h3', 'rct__name', tellFix(t.kind, t.size));
    name.tabIndex = -1;
    name.dataset.focus = `fix-${t.id}`;
    li.append(name, el('p', 'rct__where', `${t.title}: ${t.where}`));
    const at = made?.fixes.indexOf(t) ?? -1;
    if (at < 0 || !made) li.append(el('p', 'rct__result', 'Trying it…'));
    else {
      li.append(el('p', 'rct__result', resultOf(t, before, per)));
      const extent = tellExtent(t.kind, made.added.sizes[at], taken[at], per);
      if (extent) li.append(el('p', 'rct__where', extent));
    }
    const id = String(t.id);
    const others = kindsFor(t.scope).filter((k) => k !== t.kind);
    if (others.length)
      li.append(
        group(
          'Instead',
          others.map((k) => button(NAMES[k], { fix: id, kind: k, focus: `fix-${id}-${k}` })),
        ),
      );
    const sizes = [...(SIZES[t.kind] ?? [])].sort((a, b) => a - b);
    if (sizes.length)
      li.append(
        group(
          t.kind === 'fall' ? 'Fall' : 'Size',
          sizes.map((s) => {
            const b = button(sizeOf(t.kind, s), {
              fix: id,
              size: String(s),
              focus: `fix-${id}-${s}`,
            });
            b.setAttribute('aria-pressed', String(s === t.size));
            return b;
          }),
        ),
      );
    const act = el('div', 'rct__choice no-print');
    act.append(button('Show', { fix: id, act: 'show', focus: `fix-${id}-show` }));
    act.append(button('Remove', { fix: id, act: 'remove', focus: `fix-${id}-remove` }));
    li.append(act);
    return li;
  };
  const find = (list: readonly Finding[], key: string) => list.find((f) => f.key === key);
  const resultOf = (t: Tried, before: readonly Finding[], per: Per) =>
    tellChange(find(before, t.key), find(made!.findings, t.key), per);

  $('fix-list').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-fix]');
    const t = b && wanted.find((w) => String(w.id) === b.dataset.fix);
    if (!t) return;
    const { kind, size, act } = b.dataset;
    if (act === 'show') return on.go(t.places[0]);
    if (act === 'remove') {
      change(without(t.id), -1);
      const next = wanted.length ? $('fixes-title') : $('list-title');
      next.focus();
      return;
    }
    if (size && Number(size) === t.size) return;
    const swap = kind ? { kind: kind as FixKind, size: SIZES[kind as FixKind]?.[0] } : {};
    const next = fitted({ ...t, ...swap, ...(size && { size: Number(size) }) });
    const left = new Set(without(t.id));
    change(
      wanted.flatMap((w) => (w === t ? [next] : left.has(w) ? [w] : [])),
      t.id,
    );
  });
  for (const b of root.querySelectorAll<HTMLElement>('[data-rc="state"]'))
    b.addEventListener('click', () => on.turn(b.dataset.state as 'before' | 'after'));

  return {
    wanted: () => wanted,
    /** Forgets everything, for another model. */
    clear() {
      wanted = [];
      made = null;
    },
    /** Takes back what was asked for last, after a check that was stopped or that failed. */
    undo() {
      wanted = made?.fixes ?? [];
    },
    offer,
    /** Writes the list again. `parts` is the number of the model's own parts. */
    show(
      before: readonly Finding[],
      next: With | null,
      which: 'before' | 'after',
      per: Per,
      parts: number,
    ) {
      made = next;
      own = parts;
      const box = $('fix-list');
      const had = box.contains(document.activeElement)
        ? (document.activeElement as HTMLElement).dataset.focus
        : undefined;
      $('fixes').hidden = !wanted.length;
      const taken = made ? takenBy(made.ways, made.flow, made.added, own) : [];
      box.replaceChildren(...wanted.map((t) => row(t, before, per, taken)));
      // A button that is gone hands the focus to its fix.
      for (const key of had ? [had, had.split('-', 2).join('-')] : []) {
        const e = box.querySelector<HTMLElement>(`[data-focus="${key}"]`);
        e?.focus();
        if (e) break;
      }
      $('states').hidden = !made;
      for (const b of root.querySelectorAll<HTMLElement>('[data-rc="state"]'))
        b.setAttribute('aria-pressed', String(b.dataset.state === which));
      const fresh = made?.findings.filter((f) => !f.minor && !find(before, f.key)).length ?? 0;
      $('fresh').hidden = !fresh;
      $('fresh').textContent =
        fresh === 1
          ? 'One finding is new with your fixes. It is marked in the list.'
          : `${fresh} findings are new with your fixes. They are marked in the list.`;
    },
    /** Goes to the fix that was changed last, unless the visitor is busy somewhere else, and says what it did. */
    arrive(before: readonly Finding[], per: Per): string {
      const t = wanted.find((w) => w.id === last);
      if (!t || !made) return '';
      const at = document.activeElement;
      if (!at || at === document.body || $('list').contains(at) || $('fix-list').contains(at)) {
        const name = root.querySelector<HTMLElement>(`[data-focus="fix-${t.id}"]`)!;
        name.focus({ preventScroll: true });
        // With the switch above the list, if there is room for both.
        $('fixes-title').scrollIntoView({ block: 'start' });
        name.closest('li')!.scrollIntoView({ block: 'nearest' });
      }
      return `${tellFix(t.kind, t.size)}, ${t.title}: ${resultOf(t, before, per)}`;
    },
    /** The fixes in words, for the files to take away. */
    told(before: readonly Finding[], per: Per) {
      if (!made) return [];
      const { fixes, added, ways, flow } = made;
      const taken = takenBy(ways, flow, added, own);
      return fixes.map((t, i) => ({
        fix: t,
        name: tellFix(t.kind, t.size),
        result: resultOf(t, before, per),
        extent: tellExtent(t.kind, added.sizes[i], taken[i], per),
        taken: taken[i],
        /** Where its new outlets are. */
        outlets: added.sinks
          .slice(...added.sizes[i].sinks)
          .map(({ x, y, zMin, zMax }): Vec => [x, y, (zMin + zMax) / 2]),
      }));
    },
  };
}
