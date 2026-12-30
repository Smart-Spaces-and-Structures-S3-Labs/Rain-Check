/** What a visitor can take away: two tables, issues for BIM tools, and a printed sheet. */
import { bcf, csv, download, type BcfTopic } from '../spatial/files.ts';
import type { Vec3 } from '../spatial/types.ts';
import type { FixPanel } from './fix-panel.ts';
import type { Place } from './places.ts';
import { nameOf, type Finding, type PartRow } from './results.ts';
import { litres, perWords } from './scale.ts';
import type { SceneView } from './scene.ts';
import { tell } from './tell.ts';
import type { View } from './water.worker.ts';
import type { Weather } from './weather-panel.ts';

/** Issues in one BCF file. Each has a picture, so more would take long. */
const MOST = 40;

interface Shown {
  title(): string;
  view(): View;
  weather(): Weather;
  findings(): Finding[];
  /** The fixes in the model on show, in words. */
  fixes(): ReturnType<FixPanel['told']>;
  rows(): PartRow[];
  scene(): SceneView | null;
  /** Puts the picture back after others were taken. */
  after(): void;
  /** Puts the picture on the sheet. It is '' in a browser without 3D. */
  printed(image: string): HTMLImageElement;
}

const round = (v: number, by = 100) => Math.round(v * by) / by;

export function exporter(on: Shown) {
  const stem = () =>
    on
      .title()
      .replace(/\.\w+$/, '')
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .toLowerCase() || 'model';
  const inFile = (p: readonly number[]) => p.map((v, a) => v + on.view().origin[a]) as Vec3;
  /** Every place on its own, with the number of its finding. */
  const places = () =>
    on.findings().flatMap((f, i) =>
      f.places.map((p, k) => ({
        ...p,
        no: f.places.length > 1 ? `${i + 1}.${k + 1}` : String(i + 1),
        told: tell(p.place, on.view().parts),
      })),
    );
  /** Of a part of the model. The visitor's own parts have none. */
  const guid = (part: number) => on.view().parts[part]?.guid ?? '';
  /** Tables are easier to search without spaces of a special kind. */
  const plain = (text: string) => text.replaceAll('\u00a0', ' ');
  /** Where new outlets are, for whoever draws them. */
  const spots = (outlets: readonly Vec3[]) =>
    outlets.length
      ? ` New ${outlets.length > 1 ? 'outlets' : 'outlet'} at ${outlets
          .map((o) => {
            const [x, y, z] = inFile(o).map((v) => round(v));
            return `x ${x}, y ${y}, z ${z}`;
          })
          .join('; ')}.`
      : '';

  return {
    places() {
      download(
        `rain-check-${stem()}.csv`,
        csv([
          [
            'No.',
            'Finding',
            'Where',
            perWords[on.weather().per].litres,
            'Area m2',
            'Depth mm',
            'X',
            'Y',
            'Z',
            'IFC GUID',
            'IFC GUID of the part below',
            'What happens',
            'Weather',
          ],
          ...on
            .fixes()
            .map(({ name, fix, result, extent, taken, outlets }, i) => [
              `Fix ${i + 1}`,
              plain(name),
              fix.where,
              taken ? round(taken) : '',
              '',
              '',
              ...inFile(outlets[0] ?? fix.places[0].at).map((v) => round(v)),
              guid(fix.places[0].part),
              guid(fix.places[0].onto),
              plain(`${fix.title}: ${result} ${extent}`.trim() + spots(outlets)),
              on.weather().words,
            ]),
          ...places().map(({ no, told, place, litres: amount }) => [
            no,
            plain(told.title),
            told.where,
            round(amount),
            place.area ? round(place.area) : '',
            place.depth ? round(place.depth * 1000, 1) : '',
            ...inFile(place.at).map((v) => round(v)),
            guid(place.part),
            guid(place.onto),
            plain(told.text),
            on.weather().words,
          ]),
        ]),
        'text/csv',
      );
    },
    parts() {
      const { parts } = on.view();
      download(
        `rain-on-parts-${stem()}.csv`,
        csv([
          [
            'Part',
            'Class',
            'IFC GUID',
            'Outer surface m2',
            `Rain on it, ${perWords[on.weather().per].litres.toLowerCase()}`,
            'Stays dry m2',
            'Stays dry %',
            'Weather',
          ],
          ...on.rows().map((r) => {
            const p = parts[r.part];
            return [
              nameOf(p),
              p.cls,
              p.guid,
              round(r.area),
              round(r.rain),
              round(r.dry),
              r.area ? round((100 * r.dry) / r.area, 10) : '',
              on.weather().words,
            ];
          }),
        ]),
        'text/csv',
      );
    },
    bcf() {
      const scene = on.scene();
      const topic = (title: string, description: string, place: Place): BcfTopic => {
        const cam = scene?.view.camera();
        return {
          title: plain(title),
          description: plain(`${description} ${on.weather().words}`),
          type: 'Rain',
          guids: [guid(place.part), guid(place.onto)].filter(Boolean),
          camera: {
            position: inFile(cam?.position ?? place.at),
            direction: cam?.direction ?? [0, 1, 0],
            up: cam?.up ?? [0, 0, 1],
            fov: cam?.fov ?? 45,
          },
          snapshot: scene?.view.snapshot({ width: 960, height: 600 }),
        };
      };
      // The fixes come first: they are what has to be drawn.
      scene?.choose(null);
      const fixes = on.fixes().map(({ name, fix, result, extent, outlets }, i) => {
        scene?.go(fix.places[0]);
        return topic(
          `Fix ${i + 1}. ${name}: ${fix.where}`,
          `${fix.title}: ${result} ${extent}`.trim() + spots(outlets),
          fix.places[0],
        );
      });
      const topics = places()
        .slice(0, Math.max(0, MOST - fixes.length))
        .map(({ no, told, place, litres: amount }) => {
          scene?.choose(place);
          return topic(
            `${no}. ${told.title}: ${told.where}`,
            `${told.text} ${litres(amount, on.weather().per)}.`,
            place,
          );
        });
      on.after();
      download(
        `rain-check-${stem()}.bcf`,
        bcf([...fixes, ...topics], 'Rain Check') as BlobPart,
        'application/octet-stream',
      );
    },
    print() {
      const scene = on.scene();
      const img = on.printed(scene ? scene.paper({ width: 1800, height: 1000 }) : '');
      void img
        .decode()
        .catch(() => {})
        .then(() => print());
    },
  };
}
