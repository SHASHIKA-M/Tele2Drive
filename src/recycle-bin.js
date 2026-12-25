'use strict';
const crypto = require('crypto');
const { keyOf, parentOf, baseOf, norm } = require('./index-store');

function entries(index) {
  if (!Array.isArray(index.meta.recycleBin)) index.meta.recycleBin = [];
  return index.meta.recycleBin;
}

function capture(index, p, { preserve = false } = {}) {
  if (norm(p) === '/') return null;
  const root = index.get(p);
  if (!root) return null;
  const nodes = [];
  const walk = (k) => {
    const n = index.nodes.get(k);
    if (!n) return;
    nodes.push(JSON.parse(JSON.stringify(n)));
    if (n.type === 'dir') for (const child of index.children.get(k) || []) walk(child);
  };
  walk(keyOf(root.path));
  const item = { id: crypto.randomUUID(), path: root.path, deletedAt: Date.now(), preserve: !!preserve, nodes };
  entries(index).push(item);
  index.changed();
  return item.id;
}

function list(index) {
  return entries(index).map((x) => ({ id: x.id, path: x.path, deletedAt: x.deletedAt, files: x.nodes.filter((n) => n.type === 'file').length }));
}

function pathFree(index, p) {
  if (!index.get(p)) return p;
  const ext = require('path').posix.extname(p);
  const base = p.slice(0, p.length - ext.length);
  for (let i = 2; ; i++) { const next = `${base} (${i})${ext}`; if (!index.get(next)) return next; }
}

function restore(index, id) {
  const bin = entries(index);
  const item = bin.find((x) => x.id === id);
  if (!item) throw Object.assign(new Error('This item is no longer in the Recycle Bin.'), { code: 'ENOENT' });
  const rootPath = pathFree(index, norm(item.path));
  const restoredAt = Date.now();
  index.mkdirp(parentOf(rootPath));
  const mapped = new Map();
  for (const node of item.nodes.slice().sort((a, b) => a.path.length - b.path.length)) {
    const p = node.path === item.path
      ? rootPath
      : `${mapped.get(parentOf(node.path)) || rootPath}/${baseOf(node.path)}`;
    if (node.type === 'dir') {
      const target = node.path === item.path ? p : pathFree(index, p);
      index.mkdirp(target);
      const created = index.get(target);
      created.mtime = Math.max(restoredAt, node.mtime || 0);
      created.ctime = node.ctime;
      mapped.set(node.path, target);
    } else {
      const parent = mapped.get(parentOf(node.path)) || parentOf(rootPath);
      const target = pathFree(index, `${parent}/${baseOf(node.path)}`);
      index.putFile(target, { size: node.size, parts: node.parts || [], mtime: Math.max(restoredAt, node.mtime || 0), sha256: node.sha256 });
      const created = index.get(target);
      created.ctime = node.ctime;
      mapped.set(node.path, target);
    }
  }
  bin.splice(bin.indexOf(item), 1);
  if (!bin.length) delete index.meta.recycleBin;
  if (!index.meta.recycleBinRemoved) index.meta.recycleBinRemoved = {};
  index.meta.recycleBinRemoved[id] = Date.now();
  index.changed();
  return rootPath;
}

function empty(index, id) {
  const bin = entries(index);
  const removed = [];
  const keep = [];
  const ids = id ? new Set([id]) : null;
  for (const item of bin) {
    if (!ids || ids.has(item.id)) {
      if (!item.preserve) for (const n of item.nodes) if (n.type === 'file') removed.push(...(n.parts || []));
      if (!index.meta.recycleBinRemoved) index.meta.recycleBinRemoved = {};
      index.meta.recycleBinRemoved[item.id] = Date.now();
    } else keep.push(item);
  }
  if (id && keep.length === bin.length) throw Object.assign(new Error('This item is no longer in the Recycle Bin.'), { code: 'ENOENT' });
  if (keep.length) index.meta.recycleBin = keep;
  else delete index.meta.recycleBin;
  index.changed();
  return removed;
}

function purgeExpired(index, retentionDays = 30) {
  const days = Math.max(1, Number(retentionDays) || 30);
  const before = Date.now() - days * 86400000;
  const bin = entries(index);
  const expired = bin.filter((x) => x.deletedAt < before);
  if (!expired.length) return [];
  const removed = [];
  const ids = new Set(expired.map((x) => x.id));
  for (const item of expired) {
    if (!item.preserve) for (const n of item.nodes) if (n.type === 'file') removed.push(...(n.parts || []));
    if (!index.meta.recycleBinRemoved) index.meta.recycleBinRemoved = {};
    index.meta.recycleBinRemoved[item.id] = Date.now();
  }
  const remain = bin.filter((x) => !ids.has(x.id));
  if (remain.length) index.meta.recycleBin = remain;
  else delete index.meta.recycleBin;
  index.changed();
  return removed;
}

module.exports = { capture, list, restore, empty, purgeExpired };
