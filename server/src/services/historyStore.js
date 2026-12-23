import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

export class HistoryStore {
  constructor(filePath, { maxJobs = 100 } = {}) {
    this.filePath = filePath;
    this.maxJobs = Math.max(10, Number(maxJobs) || 100);
    this.writeQueue = Promise.resolve();
  }

  async _ensureFile() {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    try {
      await fs.access(this.filePath);
    } catch {
      await this._writeAtomic([]);
    }
  }

  async _writeAtomic(jobs) {
    const tmpPath = `${this.filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      await fs.writeFile(tmpPath, JSON.stringify(jobs, null, 2), 'utf8');
      await fs.rename(tmpPath, this.filePath);
    } catch (err) {
      await fs.unlink(tmpPath).catch(() => {});
      throw err;
    }
  }

  async getAll(limit = 30) {
    await this._ensureFile();
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const jobs = JSON.parse(raw);
      return Array.isArray(jobs) ? jobs.slice(0, limit) : [];
    } catch {
      return [];
    }
  }

  async addJob(job) {
    this.writeQueue = this.writeQueue.then(async () => {
      const jobs = await this.getAll(this.maxJobs);
      jobs.unshift({ ...job, createdAt: job.createdAt || new Date().toISOString() });
      await this._writeAtomic(jobs.slice(0, this.maxJobs));
    });
    return this.writeQueue;
  }

  async updateJob(jobId, patch) {
    this.writeQueue = this.writeQueue.then(async () => {
      const jobs = await this.getAll(this.maxJobs);
      const idx = jobs.findIndex((j) => j.jobId === jobId);
      if (idx !== -1) {
        jobs[idx] = { ...jobs[idx], ...patch, updatedAt: new Date().toISOString() };
        await this._writeAtomic(jobs);
      }
    });
    return this.writeQueue;
  }
}
