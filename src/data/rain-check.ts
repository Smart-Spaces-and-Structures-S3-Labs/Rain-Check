/** Copy and examples of the rain tool (/rain-check/). Figures come from the sources named beside them. */

/** Text, or text with links in it. */
export type Rich = string | (string | { label: string; href: string })[];

export interface Example {
  id: 'house' | 'digitalhub' | 'truss' | 'scan';
  /** On its button. */
  name: string;
  /** Above the 3D view while it is open. */
  title: string;
  /** In public/, or nothing for the house that the code draws. */
  file?: string;
  /** Name to open the file under, where the one in public/ is packed. */
  as?: string;
  /** Where it really stands, for the weather records. Files often have the place of the drawing program instead. */
  place?: string;
  /** What it is and who made it. Licences that ask for credit rely on this text. */
  about: Rich;
}

export const examples: readonly Example[] = [
  {
    id: 'house',
    name: 'House with mistakes',
    title: 'Example: a house with common mistakes',
    about:
      'A made-up house that we drew to show how the tool works. It has a roof without an eave, an outlet that sits too high, a balcony without a fall and sills that are too short. Open a finding to try a fix.',
  },
  {
    id: 'digitalhub',
    name: 'DigitalHub in Aachen',
    title: 'Real building: DigitalHub in Aachen',
    file: '/examples/passage/digitalhub.ifc.bin',
    as: 'DigitalHub_FM-ARC_v2.ifc',
    place: 'Aachen, Germany',
    about: [
      'An office and event building, © 2020 RWTH Aachen University, E3D Institute of Energy Efficiency and Sustainable Building (',
      { label: 'source', href: 'https://github.com/RWTH-E3D/DigitalHub' },
      ', ',
      { label: 'MIT licence', href: '/licences.txt' },
      '). The file is unchanged. It is an architectural model: it holds no roof outlets, so water stands on the green roof here. That says nothing about the real building.',
    ],
  },
  {
    id: 'truss',
    name: 'Truss in Virginia',
    title: 'Real bridge: North Channel truss, Virginia',
    file: '/examples/blind-spots/north-channel-truss.ifc',
    place: '37.1, -76.0',
    about: [
      'The 1964 truss span of the Chesapeake Bay Bridge-Tunnel. The model was made from public maps and photos, not from drawings, so sizes are approximate, and falls, drains and joints are not in it. We cut the span out of the ',
      {
        label: 'full model',
        href: 'https://github.com/buildingsmart-community/Community-Sample-Test-Files',
      },
      ' by buildingSMART Community Projects (MIT licence). Map data: © ',
      { label: 'OpenStreetMap contributors', href: 'https://www.openstreetmap.org/copyright' },
      '.',
    ],
  },
  {
    id: 'scan',
    name: 'Scanned road bridge',
    title: 'Real bridge: laser scan of a road bridge',
    file: '/examples/blind-spots/road-bridge-scan.laz',
    about: [
      'A laser scan of a concrete bridge over a road. It is bridge 8 of ',
      { label: 'SemanticBridge', href: 'https://zenodo.org/records/18738225' },
      ' by Kellner, Ferrandon Cervantes, Pan, Lu, Brilakis and Reiterer (',
      { label: 'CC BY 4.0', href: 'https://creativecommons.org/licenses/by/4.0/' },
      '). We thinned it to a point every 10 cm and took out trees, traffic and the guard rails of the road below. Nobody has compared the answer with the bridge in the rain.',
    ],
  },
];

/** Steps of the rain slider, in mm per hour, and what such rain is called (WMO). */
export const rains = [0.5, 1, 2, 3, 5, 7.5, 10, 15, 20, 30, 40, 50, 75, 100, 150] as const;
export const rainName = (r: number) =>
  r < 2.5 ? 'light rain' : r < 10 ? 'moderate rain' : r < 50 ? 'heavy rain' : 'cloudburst';
/** Beaufort scale, m/s. */
export const windName = (v: number) =>
  v < 0.3
    ? 'calm'
    : v < 3.4
      ? 'light breeze'
      : v < 5.5
        ? 'gentle breeze'
        : v < 8
          ? 'moderate breeze'
          : v < 10.8
            ? 'fresh breeze'
            : v < 13.9
              ? 'strong breeze'
              : v < 17.2
                ? 'near gale'
                : v < 20.8
                  ? 'gale'
                  : v < 24.5
                    ? 'strong gale'
                    : 'storm';

/** Clockwise from north, as on the compass of the controls. */
export const winds = [
  { from: 0, short: 'N', name: 'north' },
  { from: 45, short: 'NE', name: 'north-east' },
  { from: 90, short: 'E', name: 'east' },
  { from: 135, short: 'SE', name: 'south-east' },
  { from: 180, short: 'S', name: 'south' },
  { from: 225, short: 'SW', name: 'south-west' },
  { from: 270, short: 'W', name: 'west' },
  { from: 315, short: 'NW', name: 'north-west' },
] as const;

/**
 * What stands around the building, and how much of the wind over open land is left there, 10 m above the ground: the
 * roughness factors of EN 1991-1-4, table 4.1, for terrain categories II, III and IV, divided by the first.
 */
export const around = [
  { name: 'Open land', left: 1 },
  { name: 'Houses or trees', left: 0.75 },
  { name: 'Dense town', left: 0.54 },
] as const;

/**
 * Where the rain ends up, in the order of the page, and what that is called for a scan. Rare ends only show when there is
 * water for them, and in a scan so do those without a name of their own.
 */
export const ends: readonly { id: string; name: string; scan?: string; rare?: boolean }[] = [
  { id: 'drips', name: 'Falls clear to the ground' },
  { id: 'runs', name: 'Runs down to the ground', scan: 'Runs off the scan' },
  { id: 'drained', name: 'Goes into gutters and outlets' },
  { id: 'stays', name: 'Stays, with no way out', rare: true },
  { id: 'inside', name: 'Gets inside', rare: true },
  { id: 'lost', name: 'Could not be followed', rare: true },
];

export const method = [
  {
    title: 'Let it rain',
    body: 'Rain falls as drops of many sizes. Wind drives small drops further than large ones, so walls get wet too. Every surface is checked for what stands in the way.',
  },
  {
    title: 'Follow the water',
    body: 'A drop starts on every patch of surface. It runs down the model’s own faces, turns along kerbs, goes over edges, clings to steep undersides and drips off flat ones.',
  },
  {
    title: 'Fill the hollows',
    body: 'Where a drop has no way down, the ground around it is filled up until the water finds its lowest way out. That gives the depth and the litres.',
  },
  {
    title: 'List what stays wet',
    body: 'Hollows, level roofs, short edges and roof water on walls are listed with the names from the model. Try a fix on any of them: it becomes part of the model, and the whole check runs again.',
  },
] as const;

/** What the answer rests on. `source` is shown under the rule. */
export const rules: readonly { term: string; body: string; source: Rich }[] = [
  {
    term: 'Drops',
    body: 'Heavy rain has larger drops than light rain. A drop of 1 mm falls at about 4 m/s, one of 3 mm at about 8 m/s.',
    source: [
      'Sizes after Best (1950), as given in ',
      {
        label: 'Wind Energy Science 5, 1399',
        href: 'https://wes.copernicus.org/articles/5/1399/2020/wes-5-1399-2020.pdf',
      },
      '. Speeds after Atlas, Srivastava and Sekhon (1973).',
    ],
  },
  {
    term: 'Rain on walls',
    body: 'An open wall gets as much as ISO 15927-3 says for that rain and wind. Near a building the wind slows down and turns aside. Between 9 and 120% of the open-air amount was measured on real walls, with the most at the top corners.',
    source: [
      'ISO 15927-3:2009, and for measured walls ',
      {
        label: 'Blocken and Carmeliet, a review of wind-driven rain research',
        href: 'https://aecb.net/wp-content/uploads/2024/11/Blocken_Carmeliet_A-review-of-wind-driven-rain-research-in-building-science-2.pdf',
      },
      '.',
    ],
  },
  {
    term: 'Weather records',
    body: 'Rain and wind of every hour since 2021, averaged over cells of about 50 km. They suit a whole year. A cloudburst is far stronger than its average over 50 km, so set that by hand. In some places, mostly in the tropics, the records have far too much rain: compare the yearly total with a gauge near you.',
    source: [
      { label: 'NASA POWER', href: 'https://power.larc.nasa.gov/docs/methodology/' },
      ', from the weather model MERRA-2, with rain corrected by gauges (',
      { label: 'CC BY 4.0', href: 'https://creativecommons.org/licenses/by/4.0/' },
      '). Hours with more than 200 mm are left out as faults.',
    ],
  },
  {
    term: 'Wind between houses',
    body: 'The records give the wind over open land. Among houses or trees 75% of it is left, in a dense town 54%.',
    source: [
      'The roughness factors of EN 1991-1-4, 10 m above the ground (',
      { label: 'table 4.1', href: 'https://structuraldynamics.ulb.be/DOS/en.1991.1.4.2005.pdf' },
      ').',
    ],
  },
  {
    term: 'Ground',
    body: 'Water that gets to the ground is gone, and what lies lower isn’t checked. The ground is the terrain in the file. Without terrain, it lies 150 mm below the ground floor, which is told by the names and heights of the storeys. You can also set its height.',
    source: 'Our own choice. The answer says which height it goes by.',
  },
  {
    term: 'Left out',
    body: 'Furniture, reinforcement, lifts, vehicles, lamps and sensors. Parts without a class of their own are left out as well if their name says that they are a plant, a person or a vehicle.',
    source: 'Our own choice. The answer says what was left out, and how many parts.',
  },
  {
    term: 'Edges',
    body: 'Water lets go of an edge when it stands out at least 40 mm from the wall below. With less, it ends up on the wall again.',
    source: [
      'The distance that NHBC Standards 2025 ask for between a drip and the wall (',
      {
        label: 'summary by Ibstock',
        href: 'https://ibstock.co.uk/news/nhbc-standards-update-changes-drip-detail-requirements-for-rendered-walls',
      },
      ').',
    ],
  },
  {
    term: 'Undersides',
    body: 'Water clings to an underside that is steeper than 10° and runs along it. Below that, it drips.',
    source: 'Our own choice. We found no measured figure for water under building parts.',
  },
  {
    term: 'Falls',
    body: 'Roofs and decks with less than 1 in 80 are listed.',
    source: [
      'The least fall of a finished flat roof in BS 6229:2018 (',
      {
        label: 'summary by IKO',
        href: 'https://ikogroup.co.uk/news-advice/what-is-the-minimum-drainage-falls-for-a-single-ply-flat-roof/',
      },
      '). Balconies and bridge decks have rules of their own.',
    ],
  },
  {
    term: 'Fixes',
    body: 'A drip edge lets go of the water 45 mm in front of the wall. A gutter is 120 mm wide and 100 mm deep. A new fall gets as many outlets as it needs to stay under 150 mm of extra height.',
    source:
      'Plain shapes of our own, fitted to the edges and floors of the model. They show whether an idea works, not how to build it.',
  },
  {
    term: 'Scans',
    body: 'The points become a surface of squares that are 100 mm wide or more. Each corner lies on the plane that fits the points around it. Railings, posts, wires, people and branches are left out. A hollow counts if it is at least 10 mm deep, stands out from the bumps around it, and the points show most of its edge. Between the leaves of a tree, they don’t. The squares are laid twice, half a square apart, and a hollow has to show both times.',
    source:
      'Our own choice, tried on made-up scans with known hollows and on scans of eight bridges from the collection that our example comes from.',
  },
  {
    term: 'Joints',
    body: 'Gaps of up to 10 mm count as sealed. Water gets over steps of up to 5 mm.',
    source: 'Our own choice, because models rarely show seals.',
  },
];

export const limits = [
  'It doesn’t know how the wind bends around a building. Rain falls in straight lines here, so most walls get less than it says, and corners look no wetter than the middle.',
  'Every surface is watertight. It can’t tell you about leaks inside a wall, about water that brick or render soaks up, or about drying.',
  'It believes the model. Sills, falls, outlets and drip edges that nobody modelled are missing here too, and that is the most common reason for a finding.',
  'Below the ground, nothing is checked. Light wells, stairs to a basement and ramps to a garage are left out, unless you set the ground lower.',
  'A scan holds only what the scanner saw. Outlets that it doesn’t show are missing here, and so is water that comes from outside the scan. What a deck or a roof hides from above isn’t checked.',
  'It says where water ends up when rain goes on for long enough. It doesn’t show how fast a hollow fills. For a gutter or an outlet that you add, it gives the litres a second, not the size that you need.',
  'A thin film finds its way round dents and dirt that no model has. Take the way of a single drop as a direction, not as a promise.',
  'It checks no standard, and it doesn’t replace an architect, an engineer or a look at the building in the rain.',
] as const;

export const faq: readonly { id: string; q: string; a: Rich; open?: boolean }[] = [
  {
    id: 'files',
    q: 'Which files can I open?',
    a: 'Models as IFC, OBJ, STL, GLB or PLY, and laser scans as LAS, LAZ or PLY. An IFC model gives the best answer, because it names the parts and says which ones are gutters, outlets, doors and windows. If the building comes in several files, choose them together. Of a scan, only the top counts: a roof, a deck or a road.',
    open: true,
  },
  {
    id: 'scan',
    q: 'What makes a good scan?',
    a: 'A dry surface, because puddles leave holes in a scan. Points every 50 mm or closer, seen from above or from several places. Scans from several places have to fit together to within a centimetre or two, or a step between them can look like a puddle. Cut out trees and cars first if you can. A scan stands on its own, so open it without other files.',
  },
  {
    id: 'upload',
    q: 'Does my model leave my computer?',
    a: [
      'No. The file is read and checked in your browser. Nothing is uploaded, and closing the page forgets it. The tool uses these ',
      { label: 'open-source libraries', href: '/licences.txt' },
      '.',
    ],
  },
  {
    id: 'weather',
    q: 'What happens when I ask for weather records?',
    a: [
      'Your browser loads them from the public archive of NASA’s POWER project, which Amazon hosts. The request names an area about 300 km across. It says nothing about the place you typed or about the model. Amazon sees your internet address, as every website does. More about that is on our ',
      { label: 'privacy page', href: '/privacy/' },
      '.',
    ],
  },
  {
    id: 'fixes',
    q: 'Does a fix change my file?',
    a: 'No. It only exists here, until you close the page or open another model. To take it with you, save the issues for BIM tools (BCF): every fix is one issue, with its place, its reason and a picture.',
  },
  {
    id: 'missing',
    q: 'Why does water stand on a roof that drains well in reality?',
    a: 'Most models show flat roofs as level slabs and leave out falls and outlets. The tool can only follow what is there. Add the outlet here as a fix, or see the finding as a list of what still has to be drawn.',
  },
  {
    id: 'before',
    q: 'Has this been done before?',
    a: [
      'Parts of it have. Water that flows over shapes has been simulated in computer graphics since ',
      {
        label: '1996',
        href: 'https://graphics.cs.yale.edu/sites/default/files/dorsey_flow.pdf',
      },
      ', a ',
      {
        label: 'Revit add-in',
        href: 'https://github.com/richacquah1/RevitWindDrivenRain',
      },
      ' from 2026 maps wind-driven rain on facades, and there are ponding tools for terrain and for roofs in Rhino. We found no released tool that follows the rain over any building or bridge model and lists what stays wet. If you know one, tell us.',
    ],
  },
];
