/**
 * v1.12.2 — manual 7z export of the cold tier (opt-in, never the online path).
 *
 * Why manual: 7z/LZMA2 with `-ms=on` is a write-once/read-rarely configuration (huge
 * dictionary, single solid block, full-volume decompress). It is excellent for a backup
 * you hand to the user, and wrong for `deep_raw`, which streams archives line by line.
 *
 * Rules enforced here:
 *   - 7z is an EXTERNAL binary: we detect it, we never download it and never require it;
 *   - the source is NEVER deleted by the export (the user owns the backup lifecycle);
 *   - `7z t` runs before we report success, because one bad byte kills the whole volume;
 *   - the dictionary is capped (default 256 MB) so a backup cannot OOM the machine.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const SEVEN_ZIP_DEFAULT_DICTIONARY_MB = 256;
export const SEVEN_ZIP_MAX_DICTIONARY_MB = 512;

/** Locate a 7-Zip binary; returns null when absent (the caller must degrade cleanly). */
export function find7z({ env = process.env, platform = process.platform } = {}) {
  const isFile = (candidate) => {
    try {
      return fs.statSync(candidate).isFile();
    } catch {
      return false;
    }
  };
  const candidates = [];
  if (env.sevenZipPath) candidates.push(env.sevenZipPath);
  if (platform === 'win32') {
    for (const root of [env.ProgramFiles, env['ProgramFiles(x86)']]) {
      if (root) candidates.push(path.join(root, '7-Zip', '7z.exe'));
    }
    candidates.push('C:\\Program Files\\7-Zip\\7z.exe');
  }
  const pathDirs = String(env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean);
  const names = platform === 'win32' ? ['7z.exe', '7z'] : ['7z', '7zz'];
  for (const dir of pathDirs) {
    for (const name of names) candidates.push(path.join(dir, name));
  }
  for (const candidate of candidates) {
    if (isFile(candidate)) return candidate;
  }
  return null;
}

export function clampDictionaryMb(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return SEVEN_ZIP_DEFAULT_DICTIONARY_MB;
  return Math.max(16, Math.min(SEVEN_ZIP_MAX_DICTIONARY_MB, Math.trunc(number)));
}

/** Build the `7z a` argument list (kept pure so tests can assert it). */
export function buildExportArgs({ target, sources, dictionaryMb = SEVEN_ZIP_DEFAULT_DICTIONARY_MB } = {}) {
  if (typeof target !== 'string' || !target.trim()) throw new Error('target is required');
  if (!Array.isArray(sources) || sources.length === 0) throw new Error('at least one source is required');
  const dictionary = clampDictionaryMb(dictionaryMb);
  return [
    'a',
    '-m0=lzma2',
    '-mx=9',
    `-md=${dictionary}m`,
    '-mfb=273',
    '-ms=on',
    '-y',
    target,
    ...sources,
  ];
}

function defaultRunner(sevenZipPath) {
  return (args) =>
    new Promise((resolve) => {
      const child = spawn(sevenZipPath, args, { stdio: 'ignore', windowsHide: true });
      child.on('error', () => resolve({ code: -1 }));
      child.on('close', (code) => resolve({ code: Number(code) || 0 }));
    });
}

/**
 * Export sources into a `.7z` volume and verify it (`7z t`).
 * Never mutates or deletes the sources; on any failure the partial target is removed.
 */
export async function exportTo7z({
  sources = [],
  target,
  sevenZipPath = null,
  dictionaryMb = SEVEN_ZIP_DEFAULT_DICTIONARY_MB,
  verify = true,
  run = null,
} = {}) {
  const executable = sevenZipPath ?? find7z();
  if (!executable) {
    return { ok: false, reason: '7z-not-found', hint: 'install 7-Zip or set env sevenZipPath' };
  }
  if (typeof target !== 'string' || !target.trim()) {
    return { ok: false, reason: 'invalid-target' };
  }
  if (!Array.isArray(sources) || sources.length === 0) {
    return { ok: false, reason: 'no-sources' };
  }
  const resolvedTarget = path.resolve(target);
  const args = buildExportArgs({ target: resolvedTarget, sources, dictionaryMb });
  const runner = run ?? defaultRunner(executable);
  try {
    const created = await runner(args);
    if (created?.code !== 0) {
      fs.rmSync(resolvedTarget, { force: true });
      return { ok: false, reason: '7z-failed', code: created?.code ?? null, args };
    }
    let verified = false;
    if (verify) {
      const tested = await runner([ 't', resolvedTarget ]);
      if (tested?.code !== 0) {
        fs.rmSync(resolvedTarget, { force: true });
        return { ok: false, reason: '7z-verify-failed', code: tested?.code ?? null, args };
      }
      verified = true;
    }
    let bytes = 0;
    try {
      bytes = fs.statSync(resolvedTarget).size;
    } catch {
      /* size is informational */
    }
    return {
      ok: true,
      target: resolvedTarget,
      engine: '7z-lzma2',
      dictionaryMb: clampDictionaryMb(dictionaryMb),
      solid: true,
      verified,
      bytes,
      sources,
    };
  } catch (error) {
    fs.rmSync(resolvedTarget, { force: true });
    return { ok: false, reason: '7z-error', message: String(error?.message ?? error) };
  }
}
