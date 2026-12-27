import { existsSync, lstatSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';

const CHROMIUM_LOCK_FILES = [
  'SingletonLock',
  'SingletonSocket',
  'SingletonCookie',
  'DevToolsActivePort'
];

export function limparLocksDoPerfil(sessionName: string): void {
  const profileDir = resolve(process.cwd(), 'tokens', sessionName);
  if (!existsSync(profileDir)) return;

  for (const lockName of CHROMIUM_LOCK_FILES) {
    const lockPath = join(profileDir, lockName);
    try {
      lstatSync(lockPath);
      unlinkSync(lockPath);
    } catch {
      // O arquivo pode ter sido removido por outro processo.
    }
  }
}
