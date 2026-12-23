import fs from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';

const execFileAsync = promisify(execFile);

export async function preserveTimestampsBatch(pairs) {
  if (!Array.isArray(pairs) || pairs.length === 0) return { ok: true, count: 0 };

  const validPairs = [];
  for (const pair of pairs) {
    if (!pair?.destPath) continue;
    try {
      if (pair.srcPath) {
        const stats = await fs.stat(pair.srcPath);
        await fs.utimes(pair.destPath, stats.atime, stats.mtime);
        validPairs.push({
          dest: pair.destPath,
          creationMs: stats.birthtimeMs || stats.mtimeMs,
          writeMs: stats.mtimeMs,
        });
      } else if (typeof pair.mtimeMs === 'number' && pair.mtimeMs > 0) {
        const dt = new Date(pair.mtimeMs);
        await fs.utimes(pair.destPath, dt, dt);
        validPairs.push({
          dest: pair.destPath,
          creationMs: pair.birthtimeMs || pair.mtimeMs,
          writeMs: pair.mtimeMs,
        });
      }
    } catch {
      // Non-fatal on individual locked/unsupported files
    }
  }

  if (process.platform === 'win32' && validPairs.length > 0) {
    await applyWindowsCreationTimes(validPairs);
  }

  return { ok: true, count: validPairs.length };
}

// Batch-set Windows CreationTime/LastWriteTime via UTF-8 JSON manifest to handle quotes & Unicode.
async function applyWindowsCreationTimes(items) {
  const manifestPath = path.join(os.tmpdir(), `mp-ts-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  try {
    await fs.writeFile(manifestPath, JSON.stringify(items), 'utf8');
    const script = [
      `$items = Get-Content -LiteralPath '${manifestPath.replace(/'/g, "''")}' -Raw -Encoding UTF8 | ConvertFrom-Json`,
      `foreach ($it in $items) {`,
      `  try {`,
      `    if (Test-Path -LiteralPath $it.dest) {`,
      `      $f = Get-Item -LiteralPath $it.dest -Force`,
      `      $epoch = [datetime]'1970-01-01T00:00:00Z'`,
      `      $f.CreationTimeUtc = $epoch.AddMilliseconds([double]$it.creationMs)`,
      `      $f.LastWriteTimeUtc = $epoch.AddMilliseconds([double]$it.writeMs)`,
      `    }`,
      `  } catch {}`,
      `}`,
    ].join('\n');

    await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
      timeout: 30_000,
    });
  } catch {
    // Non-fatal: mtime was already applied via fs.utimes
  } finally {
    await fs.unlink(manifestPath).catch(() => {});
  }
}

export async function preserveSingleTimestamp(srcPath, destPath) {
  return preserveTimestampsBatch([{ srcPath, destPath }]);
}
