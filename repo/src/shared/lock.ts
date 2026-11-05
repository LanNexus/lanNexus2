import { closeSync, openSync, readFileSync, unlinkSync, writeSync } from 'node:fs';

export class LockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LockError';
  }
}

/**
 * Cross-process exclusive lock backed by a lockfile. The file contains the
 * owning PID; a stale lock whose PID is no longer alive is reclaimed so a
 * crashed process does not block the next run.
 */
export class ProcessLock {
  private fd: number | null = null;

  constructor(private readonly lockPath: string) {}

  acquire(): void {
    for (;;) {
      try {
        this.fd = openSync(this.lockPath, 'wx');
        writeSync(this.fd, String(process.pid));
        return;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;

        const pid = this.readPid();
        if (pid !== null && this.isAlive(pid)) {
          throw new LockError(
            `Another instance is already running (pid ${pid}). Stop it before running the scan.`,
          );
        }

        // Stale lock from a crashed process: remove it and retry.
        try {
          unlinkSync(this.lockPath);
        } catch {
          /* ignore */
        }
      }
    }
  }

  private readPid(): number | null {
    try {
      const pid = Number.parseInt(readFileSync(this.lockPath, 'utf8').trim(), 10);
      return Number.isNaN(pid) ? null : pid;
    } catch {
      return null;
    }
  }

  private isAlive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch (err) {
      // EPERM means the process exists but is owned by another user.
      return (err as NodeJS.ErrnoException).code === 'EPERM';
    }
  }

  release(): void {
    if (this.fd !== null) {
      try {
        closeSync(this.fd);
      } catch {
        /* ignore */
      }
      this.fd = null;
    }
    try {
      unlinkSync(this.lockPath);
    } catch {
      /* ignore */
    }
  }
}
