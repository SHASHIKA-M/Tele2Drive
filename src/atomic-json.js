'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/** Write JSON through a unique, fsynced temporary file and atomically replace the destination. */
function writeJsonAtomic(file, value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (text === undefined) throw new TypeError('JSON value must be serializable.');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let tmp = null;
  try {
    tmp = `${file}.${process.pid}.${crypto.randomBytes(8).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, text, { mode: 0o600, flag: 'wx' });
    const fd = fs.openSync(tmp, 'r+');
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
  } finally {
    if (tmp) { try { fs.unlinkSync(tmp); } catch (e) { /* best-effort temporary-file cleanup */ } }
  }
}

module.exports = { writeJsonAtomic };
