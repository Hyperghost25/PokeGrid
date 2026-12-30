import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JsonStore } from '../store.ts';

/** 32-character alphabet excluding ambiguous characters 0, O, 1, I. */
export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const CODE_LENGTH = 6;

const CODE_REGEX = new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`);

export function normalizeEventCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function isValidEventCodeFormat(code: string): boolean {
  return CODE_REGEX.test(code);
}

export function generateEventCodes(count: number, existing: ReadonlySet<string> = new Set()): string[] {
  if (!Number.isInteger(count) || count < 0) {
    throw new Error(`Invalid code count: ${count}`);
  }
  const seen = new Set<string>(existing);
  const created: string[] = [];
  const maxAttempts = Math.max(1000, count * 20);
  let attempts = 0;

  while (created.length < count) {
    attempts += 1;
    if (attempts > maxAttempts) {
      throw new Error('Could not generate enough unique event codes.');
    }
    let code = '';
    for (let i = 0; i < CODE_LENGTH; i++) {
      code += CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)];
    }
    if (!seen.has(code)) {
      seen.add(code);
      created.push(code);
    }
  }
  return created;
}

function parseArgs(argv: string[]): { count: number; storePath: string; outPath: string | null } {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  let count = 120;
  let storePath = path.resolve(__dirname, '../data/store.json');
  let outPath: string | null = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--count' && argv[i + 1]) {
      count = Number(argv[++i]);
    } else if (arg === '--store' && argv[i + 1]) {
      storePath = path.resolve(argv[++i]);
    } else if (arg === '--out' && argv[i + 1]) {
      outPath = path.resolve(argv[++i]);
    }
  }
  return { count, storePath, outPath };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { count, storePath, outPath } = parseArgs(process.argv.slice(2));
  const backupDir = path.join(path.dirname(storePath), 'backups');
  const store = new JsonStore({ filePath: storePath, backupDir });
  store.load();

  const existing = store.getAllEventCodes();
  const codes = generateEventCodes(count, existing);
  store.registerEventCodes(codes);
  store.saveNow();

  const output = `${codes.join('\n')}\n`;
  if (outPath) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, output, 'utf8');
    console.log(`Generated ${codes.length} event codes -> ${outPath} (registered in ${storePath})`);
  } else {
    process.stdout.write(output);
  }
}
