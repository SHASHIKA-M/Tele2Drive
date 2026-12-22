'use strict';
const os = require('os');

const cpuTimes = (cpus) => {
  let idle = 0, total = 0;
  for (const cpu of cpus || []) for (const [name, value] of Object.entries(cpu.times || {})) {
    total += Number(value) || 0;
    if (name === 'idle') idle += Number(value) || 0;
  }
  return { idle, total };
};

class PerformanceMonitor {
  constructor({ osModule = os, processObject = process, now = Date.now, historyLimit = 120 } = {}) {
    this.os = osModule; this.process = processObject; this.now = now;
    this.historyLimit = Math.max(2, historyLimit); this.history = [];
    this.peakRss = 0; this.lastCpu = null; this.lastSystemCpu = null; this.lastAt = null;
    this.timer = null;
  }
  sample() {
    const at = this.now();
    const mem = this.process.memoryUsage();
    const cores = Math.max(1, (this.os.cpus() || []).length);
    const totalMemory = Number(this.os.totalmem()) || 0;
    const freeMemory = Number(this.os.freemem()) || 0;
    const elapsedMs = this.lastAt === null ? 0 : Math.max(1, at - this.lastAt);
    const cpuDelta = this.lastCpu && this.process.cpuUsage ? this.process.cpuUsage(this.lastCpu) : null;
    const appCpuPercent = cpuDelta && elapsedMs ? Math.max(0, Math.min(100, (cpuDelta.user + cpuDelta.system) / (elapsedMs * 1000 * cores) * 100)) : null;
    this.lastCpu = this.process.cpuUsage ? this.process.cpuUsage() : null;
    const currentSystemCpu = cpuTimes(this.os.cpus());
    let systemCpuPercent = null;
    if (this.lastSystemCpu && currentSystemCpu.total > this.lastSystemCpu.total) {
      const all = currentSystemCpu.total - this.lastSystemCpu.total;
      const idle = currentSystemCpu.idle - this.lastSystemCpu.idle;
      systemCpuPercent = Math.max(0, Math.min(100, (1 - idle / all) * 100));
    }
    this.lastSystemCpu = currentSystemCpu;
    this.lastAt = at;
    this.peakRss = Math.max(this.peakRss, Number(mem.rss) || 0);
    const sample = {
      at, appCpuPercent, systemCpuPercent, rssBytes: Number(mem.rss) || 0,
      peakRssBytes: this.peakRss, heapUsedBytes: Number(mem.heapUsed) || 0,
      heapTotalBytes: Number(mem.heapTotal) || 0, externalBytes: Number(mem.external) || 0,
      arrayBuffersBytes: Number(mem.arrayBuffers) || 0, systemMemoryTotalBytes: totalMemory,
      systemMemoryFreeBytes: freeMemory,
      systemMemoryUsedPercent: totalMemory ? Math.max(0, Math.min(100, (1 - freeMemory / totalMemory) * 100)) : null,
      processMemoryPercent: totalMemory ? Math.max(0, Math.min(100, (Number(mem.rss) || 0) / totalMemory * 100)) : null,
      cpuCores: cores,
    };
    this.history.push(sample);
    if (this.history.length > this.historyLimit) this.history.splice(0, this.history.length - this.historyLimit);
    return sample;
  }
  snapshot() {
    if (!this.history.length) this.sample();
    const latest = this.history[this.history.length - 1];
    return { ...latest, history: this.history.slice() };
  }
  start(intervalMs = 5000) {
    if (!this.timer) {
      this.sample();
      this.timer = setInterval(() => this.sample(), Math.max(1000, intervalMs));
      if (this.timer.unref) this.timer.unref();
    }
    return this;
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
}

let shared;
function getPerformanceMonitor() {
  if (!shared) shared = new PerformanceMonitor().start();
  return shared;
}
module.exports = { PerformanceMonitor, getPerformanceMonitor, cpuTimes };
