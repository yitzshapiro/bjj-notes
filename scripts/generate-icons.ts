// Regenerate with pnpm exec tsx scripts/generate-icons.ts from the project root.
import { readFile, writeFile } from "node:fs/promises";
import sharp from "sharp";

const sizes = [16, 32, 48];

// Each ICO directory entry points to an embedded 32-bit RGBA PNG.
function favicon(images: Buffer[]) {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach((image, index) => {
    const entry = 6 + 16 * index;
    header[entry] = header[entry + 1] = sizes[index];
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(image.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += image.length;
  });
  return Buffer.concat([header, ...images]);
}

async function generate() {
  const source = await readFile("public/icons/belt.svg", "utf8");
  function render(size: number, scale = 1) {
    // Shrink only the mark for Android's circular safe area. Enlarge it in browser tabs.
    const art = size === 16
      ? source.replace('<g id="uniform">', '<use href="#mini"/><g display="none">')
      : source
          .replace('id="uniform"', `transform="translate(256 256) scale(${scale}) translate(-256 -256)"`)
          .replace('id="stitch"', size < 64 ? 'opacity="0"' : 'id="stitch"');
    const image = sharp(Buffer.from(art), { density: 216 }).resize(size);
    if (size >= 64) return image.removeAlpha().png().toBuffer();
    const mask = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 512 512"><rect width="512" height="512" rx="104"/></svg>`,
    );
    return image.composite([{ input: mask, blend: "dest-in" }]).png().toBuffer();
  }

  await writeFile("src/app/apple-icon.png", await render(180));
  await writeFile("public/icons/icon-192.png", await render(192));
  await writeFile("public/icons/icon-512.png", await render(512));
  await writeFile("public/icons/maskable-512.png", await render(512, 0.88));
  const frames = await Promise.all(sizes.map((size) => render(size, 1.14)));
  await writeFile("src/app/favicon.ico", favicon(frames));
}

void generate();
