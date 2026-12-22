import fs from 'node:fs';
import path from 'node:path';

export const NARRATOR_FILE = 'narrator.md';
export const NARRATOR_MAX_CHARS = 8000;

/** Return the exact editable Markdown, or null when the author has not created it yet. */
export function readNarratorProfile(dir: string): string | null {
  const file = path.join(dir, NARRATOR_FILE);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 64 * 1024) {
    throw new Error('Недопустимый файл narrator.md: нужен обычный текстовый файл не более 64 КБ.');
  }
  return fs.readFileSync(file, 'utf8');
}
