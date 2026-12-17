// Génère la fixture PDF des tests E2E de l'issue #4 : e2e/fixtures/sample.pdf.
//
// Régénérer : `node scripts/generate-e2e-pdf.mjs` (à relancer seulement si l'on
// change les dimensions ou la composition ; le binaire versionné est la
// référence, comme `image.jpg` pour `generate-e2e-image.mjs`).
//
// Déterminisme : PDF 1.4 écrit à la main, flux non compressés, géométrie pure
// (rectangles et aplats uniquement) — aucun texte, donc aucune police : le rendu
// des polices varie selon les plateformes et les données incorporées. Deux pages
// distinctes : `usePdfConverter.convert` doit produire au moins une page pour
// l'export local, et la distinction des pages vérifie au E2E que la conversion
// itinère bien toutes les pages (socle de l'issue #4, lot 5).
//
// Le fichier est volontairement minimal (quelques centaines d'octets) : il est
// passible d'être encodé en base64 dans le `addInitScript` du harnais OPFS
// (`e2e/helpers/local-files.ts`) et écrit dans `navigator.storage` du navigateur.
import { writeFileSync } from 'node:fs';
import path from 'node:path';

const PAGE_WIDTH = 200;
const PAGE_HEIGHT = 140;

/** Quadripème `x y w h re` en aplat `color` (RGB 0–1). */
const filledRect = ([x, y, w, h], color) => `${color.join(' ')} rg ${x} ${y} ${w} ${h} re f`;

/** Contour noir `x y w h re` de largeur donnée. */
const strokedRect = ([x, y, w, h], lineWidth) => `0 0 0 RG ${lineWidth} w ${x} ${y} ${w} ${h} re S`;

/** Page blanche cerclée de noir, trois aplats en composition variable. */
const pageContent = (bands) =>
  [
    filledRect([0, 0, PAGE_WIDTH, PAGE_HEIGHT], [1, 1, 1]),
    strokedRect([2, 2, PAGE_WIDTH - 4, PAGE_HEIGHT - 4], 2),
    ...bands.map((band) => filledRect(band.rect, band.color)),
  ].join('\n');

// Deux pages : mêmes emplacements attendus, couleurs et géométries distinctes —
// toute comparaison octet à octet entre pages doit donc différer.
const PAGES = [
  [
    { rect: [20, 80, 60, 40], color: [0.12, 0.23, 0.56] },
    { rect: [20, 30, 160, 40], color: [0.64, 0.14, 0.18] },
    { rect: [120, 80, 60, 40], color: [0.18, 0.49, 0.23] },
  ],
  [
    { rect: [20, 80, 160, 40], color: [0.18, 0.49, 0.23] },
    { rect: [20, 30, 60, 40], color: [0.12, 0.23, 0.56] },
    { rect: [120, 30, 60, 40], color: [0.64, 0.14, 0.18] },
  ],
];

// Assemblage PDF : objets numérotés (1 catalog, 2 pages, 3.. page N, puis les
// flux), xref à offsets réels calculés sur les octets produits. Encodage
// latin1 : tout le fichier est en ASCII.
const pageObjectId = (index) => index + 3;
const streamObjectId = (index) => index + 3 + PAGES.length;
const objects = [
  '<< /Type /Catalog /Pages 2 0 R >>',
  `<< /Type /Pages /Kids [${PAGES.map((_, i) => `${String(pageObjectId(i))} 0 R`).join(' ')}] /Count ${String(PAGES.length)} >>`,
  ...PAGES.map(
    (_, i) =>
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${String(PAGE_WIDTH)} ${String(PAGE_HEIGHT)}] /Resources << /ProcSet [/PDF] >> /Contents ${String(streamObjectId(i))} 0 R >>`,
  ),
];
const streams = PAGES.map((bands) => pageContent(bands));

const chunks = [];
const offsets = [];
let position = 0;
const push = (text) => {
  const buf = Buffer.from(text, 'latin1');
  chunks.push(buf);
  position += buf.byteLength;
};

push('%PDF-1.4\n');
objects.forEach((dict, index) => {
  offsets.push(position);
  push(`${String(index + 1)} 0 obj\n${dict}\nendobj\n`);
});
streams.forEach((stream, index) => {
  offsets.push(position);
  push(
    `${String(streamObjectId(index))} 0 obj\n<< /Length ${String(Buffer.byteLength(stream, 'latin1'))} >>\nstream\n${stream}\nendstream\nendobj\n`,
  );
});
const xrefOffset = position;
const entries = offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n `);
push(`xref\n0 ${String(offsets.length + 1)}\n0000000000 65535 f \n${entries.join('\n')}\n`);
push(
  `trailer\n<< /Size ${String(offsets.length + 1)} /Root 1 0 R >>\nstartxref\n${String(xrefOffset)}\n%%EOF\n`,
);

const out = path.resolve('e2e/fixtures/sample.pdf');
writeFileSync(out, Buffer.concat(chunks));
console.log(
  `Fixture écrite : ${out} (${String(PAGES.length)} pages, ${String(PAGE_WIDTH)}×${String(PAGE_HEIGHT)} pt)`,
);
