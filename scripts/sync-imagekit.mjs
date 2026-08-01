import { writeFile } from 'node:fs/promises';
import path from 'node:path';

function normalizeFolder(rawFolder) {
  const cleaned = (rawFolder || '/Galeria').trim().replace(/^\/+|\/+$/g, '');
  return cleaned ? `/${cleaned}/` : '/';
}

const PRIVATE_KEY = process.env.IMAGEKIT_PRIVATE_KEY;
const FOLDER = normalizeFolder(process.env.IMAGEKIT_FOLDER);
const OUTPUT_PATH = path.resolve('Modules/Gallery/galeria.json');
const IGNORED_FILES = new Set(['default-image.jpg']);

if (!PRIVATE_KEY) {
  console.error('Error: IMAGEKIT_PRIVATE_KEY environment variable is required.');
  process.exit(1);
}

const authHeader = `Basic ${Buffer.from(`${PRIVATE_KEY}:`).toString('base64')}`;

function stripImageKitSuffix(baseName) {
  const match = baseName.match(/^(.+)_([A-Za-z0-9_-]{8,10})$/);
  if (!match) return baseName;
  const suffix = match[2];
  const looksRandom =
    /[a-z][A-Z]/.test(suffix) ||
    /[A-Z]{2}[a-z]/.test(suffix) ||
    (/[a-zA-Z]/.test(suffix) && /\d/.test(suffix)) ||
    /[_-]$/.test(suffix);
  return looksRandom ? match[1] : baseName;
}

function formatTitle(file) {
  const customTitle = file.customMetadata?.title;
  if (typeof customTitle === 'string' && customTitle.trim()) {
    return customTitle.trim();
  }

  const baseName = stripImageKitSuffix(file.name.replace(/\.[^/.]+$/, ''));
  const cleaned = baseName
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return 'Brahma';

  return cleaned.replace(/\b\w/g, (char) => char.toUpperCase());
}

async function fetchAllImages() {
  const files = [];
  const limit = 1000;
  let skip = 0;

  while (true) {
    const params = new URLSearchParams({
      fileType: 'image',
      limit: String(limit),
      skip: String(skip),
    });

    if (FOLDER && FOLDER !== '/') {
      params.set('path', FOLDER);
    }

    const response = await fetch(`https://api.imagekit.io/v1/files?${params.toString()}`, {
      headers: { Authorization: authHeader },
    });

    if (!response.ok) {
      throw new Error(`ImageKit API error (${response.status})`);
    }

    const batch = await response.json();
    if (!Array.isArray(batch) || batch.length === 0) break;

    files.push(...batch);
    if (batch.length < limit) break;
    skip += limit;
  }

  return files;
}

async function main() {
  const allFiles = await fetchAllImages();

  const isSafeImageKitUrl = (value) => {
    try {
      const parsed = new URL(value);
      return parsed.protocol === 'https:' && parsed.hostname === 'ik.imagekit.io';
    } catch {
      return false;
    }
  };

  const images = allFiles
    .filter((file) => file.type === 'file' && !IGNORED_FILES.has(file.name) && isSafeImageKitUrl(file.url))
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .map((file) => {
      const title = formatTitle(file);
      const entry = {
        src: file.url,
        alt: title,
        title,
      };
      if (typeof file.width === 'number' && file.width > 0) {
        entry.width = file.width;
      }
      if (typeof file.height === 'number' && file.height > 0) {
        entry.height = file.height;
      }
      return entry;
    });

  const payload = { aves: images };
  await writeFile(OUTPUT_PATH, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  console.log(`Synced ${images.length} images to Modules/Gallery/galeria.json`);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
