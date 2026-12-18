import type { Locator } from '@playwright/test';
import { inflateSync } from 'node:zlib';

// Preuves de rendu par capture d'écran (issue #4, lot 6). Les specs E2E asserts
// d'habitude par rôles accessibles et réponses réseau ; un fichier local restauré
// n'a ni l'un ni l'autre côté visualiseur : OpenSeadragon affiche l'image via une
// URL `blob:` créée depuis les octets lus par la poignée, et le drawer de l'app
// n'émet jamais d'événement observable dans le DOM (constat Q9, `developpement.md`).
// La seule preuve que « l'image est rendue à l'écran » est donc pixel : une
// capture de la zone centrale du visualiseur, décodée ici en PNG (format natif des
// captures Playwright) et comparée à elle-même. Un visualiseur vide (échec de
// lecture ou de décodage) est uniforme ; une page de la fixture PDF (fond blanc +
// aplats colorés, `scripts/generate-e2e-pdf.mjs`) ne l'est jamais.

const paeth = (a: number, b: number, c: number): number => {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

/** Décode un PNG 8 bits non entrelacé (sortie native de `page.screenshot`). */
const decodePng = (
  png: Buffer,
): { width: number; height: number; channels: number; data: Buffer } => {
  if (png.readUInt32BE(0) !== 0x89504e47 || png.toString('ascii', 1, 4) !== 'PNG') {
    throw new Error('capture Playwright attendue au format PNG');
  }
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idat: Buffer[] = [];
  let pos = 8;
  while (pos + 8 <= png.length) {
    const length = png.readUInt32BE(pos);
    const type = png.toString('ascii', pos + 4, pos + 8);
    const body = png.subarray(pos + 8, pos + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      bitDepth = body[8]!;
      colorType = body[9]!;
      interlace = body[12]!;
    } else if (type === 'IDAT') {
      idat.push(body);
    }
    pos += 12 + length;
  }
  if (bitDepth !== 8 || interlace !== 0) {
    throw new Error(
      `PNG non pris en charge (bitDepth=${String(bitDepth)}, interlace=${String(interlace)})`,
    );
  }
  const channels =
    colorType === 6
      ? 4
      : colorType === 2
        ? 3
        : colorType === 4
          ? 2
          : colorType === 0
            ? 1
            : undefined;
  if (channels === undefined) {
    throw new Error(`type de couleur PNG inconnu : ${String(colorType)}`);
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const data = Buffer.alloc(height * stride);
  let offset = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[offset++];
    const line = raw.subarray(offset, offset + stride);
    offset += stride;
    const current = data.subarray(y * stride, (y + 1) * stride);
    const above = y > 0 ? data.subarray((y - 1) * stride, y * stride) : undefined;
    line.copy(current);
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? current[x - channels] : 0;
      const up = above?.[x] ?? 0;
      const upLeft = above !== undefined && x >= channels ? above[x - channels] : 0;
      const value = current[x];
      const add =
        filter === 0
          ? 0
          : filter === 1
            ? left
            : filter === 2
              ? up
              : filter === 3
                ? (left + up) >> 1
                : filter === 4
                  ? paeth(left, up, upLeft)
                  : (() => {
                      throw new Error(`filtre PNG inconnu : ${String(filter)}`);
                    })();
      current[x] = (value + add) & 0xff;
    }
  }
  return { width, height, channels, data };
};

/** Nombre de couleurs distinctes dans une capture PNG (uniforme ⇒ 1). */
export const countDistinctColors = (png: Buffer): number => {
  const { channels, data } = decodePng(png);
  const colors = new Set<number>();
  for (let i = 0; i < data.length; i += channels) {
    let packed = 0;
    for (let c = 0; c < channels; c++) {
      packed = packed * 256 + data[i + c];
    }
    colors.add(packed);
  }
  return colors.size;
};

/**
 * Capture la zone centrée de `w`×`h` px au milieu de la boîte englobante du
 * localiseur (le visualiseur : l'image de la fixture s'affiche centrée au zoom
 * 0,5 de `CanvasViewerOSDContent`, les contrôles OSD aux coins en sont exclus).
 */
export const screenshotCenter = async (locator: Locator, w: number, h: number): Promise<Buffer> => {
  const box = await locator.boundingBox();
  if (box === null) {
    throw new Error('zone de capture introuvable (élément non visible)');
  }
  const clip = {
    x: Math.round(box.x + box.width / 2 - w / 2),
    y: Math.round(box.y + box.height / 2 - h / 2),
    width: w,
    height: h,
  };
  return locator.page().screenshot({ clip });
};
