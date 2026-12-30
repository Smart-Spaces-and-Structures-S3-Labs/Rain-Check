/** The weather controls: rain and wind set by hand, or taken from the records of the place where the building stands. */
import { around, rainName, rains, windName, winds } from '../../data/rain-check.ts';
import {
  coordinates,
  labelOf,
  match,
  near,
  placeIn,
  townsIn,
  type Site,
  type Town,
} from './place.ts';
import { falls, onWall, steady, type Storm } from './rain.ts';
import type { Records, Setting } from './records.ts';
import { say, type Per } from './scale.ts';

export interface Weather {
  storm: Storm;
  /** What the amounts of water are about. */
  per: Per;
  /** Where the wind comes from in the model: degrees clockwise from its y axis. */
  from: number;
  /** One sentence for the printed sheet and the tables. */
  words: string;
}

export interface WeatherPanel {
  now(): Weather;
  /** Takes over what a file says about its place and about north. `place` is what is known about it anyway. */
  site(site: Site, place?: string): void;
}

const TOWNS = '/data/rain-check/towns.txt';
/** Rose: middle, longest petal, and half the width of a petal in degrees. */
const ROSE = { middle: 60, long: 44, half: 19 };

const turn = (degrees: number) => ((degrees % 360) + 360) % 360;
/** The wind of the compass that is nearest to a direction. */
const windAt = (degrees: number) => winds[Math.round(turn(degrees) / 45) % 8];
const dateWords = (day: string) =>
  new Date(`${day}T00:00Z`).toLocaleDateString('en-GB', { dateStyle: 'long', timeZone: 'UTC' });
const clock = (hour: number) => `${String(hour % 24).padStart(2, '0')}:00`;

/** `changed` is told whether the visitor has let go of the control. */
export function weatherPanel(root: HTMLElement, changed: (settled: boolean) => void): WeatherPanel {
  const $ = <T extends Element = HTMLInputElement>(name: string) =>
    root.querySelector<T>(`[data-rc="${name}"]`)!;
  const north = $('north');
  const turned = () => (Number.isFinite(north.valueAsNumber) ? turn(north.valueAsNumber) : 0);

  // ---- By hand ------------------------------------------------------------------------------------------------------
  const rain = $('rain');
  const wind = $('wind');
  const sides = [...root.querySelectorAll<HTMLInputElement>('[data-rc="from"]')];
  const rate = () => rains[Number(rain.value)];
  const speed = () => Number(wind.value);
  const side = () => winds.find((w) => sides.some((s) => s.checked && Number(s.value) === w.from))!;
  const rainWords = () => `${rate()} mm an hour, ${rainName(rate())}`;
  const windWords = () =>
    speed()
      ? `${speed()} m/s (${Math.round(speed() * 3.6)} km/h), ${windName(speed())}`
      : 'none, rain falls straight down';
  const write = () => {
    $<HTMLElement>('rain-text').textContent = rainWords();
    $<HTMLElement>('wind-text').textContent = windWords();
    rain.setAttribute('aria-valuetext', rainWords());
    wind.setAttribute('aria-valuetext', windWords());
    $<SVGGElement>('arrow').setAttribute('transform', `rotate(${side().from})`);
    $<SVGGElement>('arrow').toggleAttribute('data-still', !speed());
  };
  const byHand = (): Weather => {
    const from = turn(side().from + turned());
    const blow = speed()
      ? `wind ${speed()} m/s from the ${side().name} (${windName(speed())})`
      : 'no wind';
    return {
      storm: steady(rate(), speed(), from),
      per: 'hour',
      from,
      words: `Rain of ${rate()} mm an hour (${rainName(rate())}), ${blow}.`,
    };
  };
  for (const input of [rain, wind]) {
    input.addEventListener('input', () => {
      write();
      changed(false);
    });
    input.addEventListener('change', () => changed(true));
  }
  for (const input of sides)
    input.addEventListener('change', () => {
      write();
      changed(true);
    });

  // ---- From records -------------------------------------------------------------------------------------------------
  const place = $('place');
  const which = $<HTMLSelectElement>('which');
  const shelter = $<HTMLSelectElement>('shelter');
  const day = $('day');
  const get = $<HTMLButtonElement>('get');
  let mode: 'hand' | 'records' = 'hand';
  let towns: Promise<Town[]> | null = null;
  let tools: typeof import('./records.ts') | null = null;
  let records: Records | null = null;
  /** The place that the records are for, the text that asked for it, and the weather that was made from them last. */
  let where = '';
  let asked = '';
  let shown: Weather | null = null;
  /** Records that are on their way, and the text that asked for them. The field may say something else by now. */
  let loading: { stop: AbortController; text: string } | null = null;
  /** What the file on show says about its place, as it was put into the field. */
  let filled = '';

  /** All towns, or none while the list can't be loaded. The next call then tries again. */
  const list = () =>
    (towns ??= fetch(TOWNS)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
      .then(townsIn)
      .catch(() => {
        towns = null;
        return [];
      }));
  const status = (text: string, error = false) => {
    const s = $<HTMLElement>('records-status');
    s.textContent = text;
    s.hidden = !text;
    s.toggleAttribute('data-error', error);
  };
  /** The button is only there while it would bring something new. */
  const offer = () => {
    const text = place.value.trim();
    $<HTMLElement>('ask').hidden = Boolean(records) && !loading && text === asked;
    if (loading?.text === text) get.setAttribute('aria-disabled', 'true');
    else get.removeAttribute('aria-disabled');
  };
  /** The place that a text stands for, its name, and a sentence that tells what the text was taken for. */
  const spotOf = (text: string, all: readonly Town[]) => {
    const found = text ? placeIn(text, all) : null;
    if (!found) return null;
    const { at, town } = found;
    const by = town ? null : near(at, all);
    const close = Boolean(by && by.far < 30);
    return {
      at,
      label: town ? labelOf(town) : by && close ? labelOf(by.town) : coordinates(at),
      words: town
        ? `${labelOf(town)}: ${coordinates(at)}.`
        : by
          ? `${coordinates(at)}, ${close ? 'near' : `${Math.round(by.far / 10) * 10} km from`} ${labelOf(by.town)}.`
          : `${coordinates(at)}.`,
    };
  };
  /** Says what the text in the field was taken for, and whose weather is on show while that is another place's. */
  const readPlace = async () => {
    offer();
    const all = await list();
    const text = place.value.trim();
    const note = !text
      ? 'A town, or coordinates such as 50.8, 6.1.'
      : (spotOf(text, all)?.words ??
        (all.length
          ? 'No town of that name in the list. Try a larger one nearby, or coordinates such as 50.8, 6.1.'
          : 'The list of towns could not be loaded. Try again, or type coordinates such as 50.8, 6.1.'));
    $<HTMLElement>('place-note').textContent =
      records && text !== asked ? `${note} The weather on show is still that of ${where}.` : note;
  };

  /** Rain on open walls, by the way they face, as a drawing with north up. */
  const drawRose = (r: Records) => {
    const { onWalls, strongest, weakest } = walls(r);
    const { middle, long, half } = ROSE;
    const at = (degrees: number, radius: number) => {
      const a = (degrees / 180) * Math.PI;
      return `${(middle + Math.sin(a) * radius).toFixed(1)} ${(middle - Math.cos(a) * radius).toFixed(1)}`;
    };
    root.querySelectorAll<SVGPathElement>('[data-rc="petal"]').forEach((p, i) => {
      const l = Math.max(1, (long * onWalls[i]) / onWalls[strongest]);
      const d = winds[i].from;
      p.setAttribute(
        'd',
        `M${middle} ${middle}L${at(d - half, l)}A${l.toFixed(1)} ${l.toFixed(1)} 0 0 1 ${at(d + half, l)}Z`,
      );
      p.querySelector('title')!.textContent = `${winds[i].name}: ${say(onWalls[i])} litres`;
    });
    $<HTMLElement>('rose-text').textContent =
      `In an average year, a square metre of open wall that faces ${winds[strongest].name} gets ${say(onWalls[strongest])} litres of rain. One that faces ${winds[weakest].name} gets ${say(onWalls[weakest])}.`;
  };
  const walls = (r: Records) => {
    const year = tools!.yearOf(r, { turn: 0, shelter: Number(shelter.value) });
    const onWalls = winds.map((w) => onWall(year, w.from));
    return {
      onWalls,
      strongest: onWalls.indexOf(Math.max(...onWalls)),
      weakest: onWalls.indexOf(Math.min(...onWalls)),
    };
  };

  /** Makes the weather that is chosen from the records, and says what it is. */
  const make = () => {
    if (!records || !tools) return;
    const r = records;
    const setting: Setting = { turn: turned(), shelter: Number(shelter.value) };
    $<HTMLElement>('day-field').hidden = which.value !== 'day';
    const arrow = $<SVGGElement>('rose-arrow');
    const less = setting.shelter < 1 ? ', less between houses' : '';
    if (which.value === 'year') {
      const storm = tools.yearOf(r, setting);
      const { strongest } = walls(r);
      const { years } = r;
      const span =
        years.at(-1)! - years[0] === years.length - 1
          ? `${years[0]} to ${years.at(-1)}`
          : years.join(', ');
      arrow.toggleAttribute('data-off', true);
      shown = {
        storm,
        per: 'year',
        from: turn(winds[strongest].from + setting.turn),
        words: `An average year in ${where} (${span}): ${say(falls(storm))} mm of rain.`,
      };
    } else {
      const best = tools.extremes(r);
      const one = which.value === 'day';
      const from = one ? tools.hourOf(r, day.value) : best[which.value as 'wall' | 'roof'];
      const to = from + (one ? 24 : 1);
      const { hours, water, speed: blow, from: side } = tools.spell(r, from, to);
      if (!(water >= 0.1)) {
        status(
          !one
            ? 'No hour in these records has more than a trace of rain. The picture stays as it was.'
            : hours
              ? `No rain on ${dateWords(day.value)} in these records. The picture stays as it was.`
              : 'These records don’t have that day.',
        );
        return;
      }
      const start = tools.dayOf(r, from);
      const time = one ? '' : `, ${clock(from)} to ${clock(from + 1)} solar time`;
      arrow.toggleAttribute('data-off', false);
      arrow.setAttribute(
        'transform',
        `translate(${ROSE.middle} ${ROSE.middle}) rotate(${Math.round(side)})`,
      );
      shown = {
        storm: tools.hoursOf(r, from, to, setting),
        per: one ? 'spell' : 'hour',
        from: turn(side + setting.turn),
        words: `${where}, ${dateWords(start)}${time}: ${say(water)} mm of rain, wind ${say(blow)} m/s from the ${windAt(side).name}${less}.`,
      };
    }
    status('');
    $<HTMLElement>('record-words').textContent = shown.words;
  };

  /** Drops what is on its way. */
  const stop = () => {
    loading?.stop.abort();
    loading = null;
  };
  const load = async () => {
    stop();
    const mine = (loading = { stop: new AbortController(), text: place.value.trim() });
    void readPlace();
    try {
      const spot = spotOf(mine.text, await list());
      if (loading !== mine) return;
      if (!spot) {
        status('');
        place.focus();
        return;
      }
      const words = `Loading the records for ${spot.label}`;
      status(words);
      tools ??= await import('./records.ts');
      const got = await tools.recordsAt(spot.at, {
        signal: mine.stop.signal,
        onStep: (done, of) => {
          if (loading === mine) status(`${words}, ${done} of ${of} files`);
        },
      });
      if (loading !== mine) return;
      if (!got.years.length) throw new Error('No complete year');
      if (falls(tools.yearOf(got, { turn: 0, shelter: 1 })) < 0.1) {
        status(
          `There is no rain in the records for ${spot.label}, only snow or nothing at all.`,
          true,
        );
        return;
      }
      records = got;
      where = spot.label;
      asked = mine.text;
      const last = got.start + (got.rain.length - 1) * 3_600_000;
      day.min = tools.dayOf(got, 0);
      day.max = new Date(last).toISOString().slice(0, 10);
      if (!day.value || day.value < day.min || day.value > day.max)
        day.value = tools.dayOf(got, tools.extremes(got).day);
      $<HTMLElement>('records').hidden = false;
      drawRose(got);
      make();
      const odd = $<HTMLElement>('odd');
      odd.hidden = !got.odd.length;
      odd.textContent = `The archive’s rain for ${got.odd.join(' and ')} can’t be right here, so it is left out.`;
      // The button goes, unless the field names another place by now.
      if (document.activeElement === get && place.value.trim() === asked) which.focus();
      changed(true);
    } catch {
      if (loading !== mine) return;
      status(
        'The records could not be loaded. Check your connection and try again, or set the weather by hand.',
        true,
      );
    } finally {
      if (loading === mine) {
        loading = null;
        void readPlace();
      }
    }
  };

  for (const b of root.querySelectorAll<HTMLButtonElement>('[data-rc="source"]'))
    b.addEventListener('click', () => {
      mode = b.dataset.source as typeof mode;
      for (const o of root.querySelectorAll('[data-rc="source"]'))
        o.setAttribute('aria-pressed', String(o === b));
      $<HTMLElement>('by-hand').hidden = mode !== 'hand';
      $<HTMLElement>('by-records').hidden = mode !== 'records';
      if (mode === 'records') void readPlace();
      changed(true);
    });
  place.addEventListener('input', () => {
    offer();
    void list().then((all) => {
      const found = match(place.value, all).map((t) => {
        const o = document.createElement('option');
        o.value = labelOf(t);
        return o;
      });
      $<HTMLElement>('towns').replaceChildren(...found);
    });
  });
  place.addEventListener('change', () => void readPlace());
  // On to the button. Nothing is fetched before that is pressed.
  place.addEventListener('keyup', (e) => {
    if (e.key === 'Enter' && !$<HTMLElement>('ask').hidden) get.focus();
  });
  get.addEventListener('click', () => {
    if (loading?.text !== place.value.trim()) void load();
  });
  for (const input of [which, day, shelter])
    input.addEventListener('change', () => {
      if (input === shelter && records) drawRose(records);
      make();
      changed(true);
    });
  north.addEventListener('change', () => {
    make();
    changed(true);
  });
  // The first choice is the wind as recorded.
  shelter.value = String(around[0].left);
  write();

  return {
    now: () => (mode === 'records' && shown ? shown : byHand()),
    site(site, known) {
      north.value = String(site.north ?? 0);
      const { at } = site;
      const next = known ?? (at ? `${at.lat.toFixed(2)}, ${at.lon.toFixed(2)}` : '');
      // Without a place in this file, the one of the last file goes, but not one that the visitor typed.
      if (next || place.value === filled) place.value = filled = next;
      // Records that are on their way for the last file's place are not for this one.
      if (loading && loading.text !== place.value.trim()) {
        stop();
        status('');
      }
      make();
      if (mode === 'records') void readPlace();
      changed(true);
    },
  };
}
