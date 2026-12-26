'use strict';
// Preview classification, escaping and bounded text reads (Drive upgrade phase 5).
const assert = require('assert');
const previa = require('../src/previas-conteudo');

let n = 0;
const ok = async (name, fn) => { await fn(); n++; console.log(`ok ${n} - ${name}`); };
const semHtmlCru = (html) => { assert.ok(!/<(?!\/?(span|pre|code|b|i|em|strong|h[1-6]|p|ul|ol|li|blockquote|hr|a|table|thead|tbody|tr|th|td|br)\b)/i.test(html), 'unexpected markup: ' + html.slice(0, 120)); };

(async () => {
  await ok('classifies media, documents and source files', () => {
    assert.strictEqual(previa.classificar('/a/photo.JPG').previa, 'imagem');
    assert.strictEqual(previa.classificar('/a/clip.mp4').previa, 'video');
    assert.strictEqual(previa.classificar('/a/voice.ogg').previa, 'audio');
    assert.strictEqual(previa.classificar('/a/manual.pdf').previa, 'pdf');
    assert.strictEqual(previa.classificar('/a/readme.md').previa, 'markdown');
    assert.strictEqual(previa.classificar('/a/main.js').previa, 'codigo');
    assert.strictEqual(previa.classificar('/a/notes.txt').previa, 'texto');
    assert.strictEqual(previa.classificar('/a/build.log').previa, 'codigo');
    assert.strictEqual(previa.classificar('/a/table.csv').previa, 'texto');
    assert.strictEqual(previa.classificar('/a/sheet.xlsx').previa, 'arquivo');
    assert.strictEqual(previa.classificar('/a/setup.exe').previa, 'arquivo');
  });

  await ok('unknown extensions only become text when they are small', () => {
    assert.strictEqual(previa.classificar('/a/blob.xyz', { tamanho: 1024 }).previa, 'texto');
    assert.strictEqual(previa.classificar('/a/blob.xyz', { tamanho: previa.LIMITE_TEXTO + 1 }).previa, 'arquivo');
    assert.strictEqual(previa.classificar('/a/blob.xyz').previa, 'arquivo');
  });

  await ok('binary sniffing stops at a NUL byte', () => {
    assert.strictEqual(previa.pareceBinario(Buffer.from('plain utf8 text')), false);
    assert.strictEqual(previa.pareceBinario(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00])), true);
    assert.strictEqual(previa.pareceBinario(Buffer.from(Array(9000).fill(65))), false);
  });

  await ok('highlighter escapes markup from the file and only emits its own spans', () => {
    const html = previa.realcarCodigo('<script>alert(1)</script> const x = "<b>&</b>"; // note\n1');
    assert.ok(!html.includes('<script>'));
    assert.ok(html.includes('&lt;script&gt;'));
    assert.ok(html.includes('class="tk-kw"'));
    assert.ok(html.includes('class="tk-str"'));
    semHtmlCru(html);
  });

  await ok('highlighter never throws on unbalanced input and honours the limit', () => {
    const cru = 'const a = "unterminated\n/* open comment\n(((((((((';
    assert.doesNotThrow(() => previa.realcarCodigo(cru));
    const grande = 'x'.repeat(50 * 1024);
    assert.ok(previa.realcarCodigo(grande, 1024).length < 4 * 1024);
  });

  await ok('markdown escapes HTML and only links http(s)', () => {
    const html = previa.markdownParaHtml([
      '# Title', '', '**bold** and `code`', '',
      '[ok](https://example.com/a?b=1&c=2)', '[bad](javascript:alert(1))', '[rel](./local.txt)', '',
      '- one', '- two', '', '> quote', '', '```js', 'const a = 1 < 2;', '```',
      '', '<img src=x onerror=alert(1)>',
    ].join('\n'));
    assert.ok(html.includes('<h1>Title</h1>'));
    assert.ok(html.includes('href="https://example.com/a?b=1&amp;c=2"'));
    assert.ok(!html.includes('href="javascript'));
    assert.ok(html.includes('[bad](javascript:alert(1))'), 'unsafe link stays literal text');
    assert.ok(!html.includes('href="./local.txt"'));
    assert.ok(!html.includes('<img'));
    assert.ok(html.includes('&lt;img'));
    assert.ok(html.includes('const a = 1 &lt; 2;'));
    assert.ok(html.includes('<blockquote>'));
    semHtmlCru(html);
  });

  await ok('info() reports type, size, mtime and encryption from an index node', () => {
    const i = previa.info('/Docs/notes.txt', { size: 2048, mtime: 1700000000000, parts: [{ msgId: 1, size: 2048, cx: true }] });
    assert.strictEqual(i.previa, 'texto');
    assert.strictEqual(i.size, 2048);
    assert.strictEqual(i.mtime, 1700000000000);
    assert.strictEqual(i.encrypted, true);
    assert.strictEqual(previa.info('/Docs/x.pdf', { size: 10, parts: [{ msgId: 2, size: 10 }] }).encrypted, false);
  });

  await ok('lerTexto decodes text across parts and reports truncation', async () => {
    const buf = Buffer.from('hello world ', 'utf8');
    const partes = [{ size: buf.length, msgId: 1 }, { size: buf.length, msgId: 2 }];
    const ler = (part) => (async function* () { yield buf; })();
    const r = await previa.lerTexto(partes, ler);
    assert.strictEqual(r.binario, false);
    assert.strictEqual(r.texto, 'hello world hello world ');
    assert.strictEqual(r.truncado, false);
    const cortado = await previa.lerTexto([{ size: 1000, msgId: 3 }], () => (async function* () { yield Buffer.alloc(1000, 65); })(), { limite: 100 });
    assert.strictEqual(cortado.lido, 100);
    assert.strictEqual(cortado.truncado, true);
    assert.strictEqual(cortado.texto.length, 100);
  });

  await ok('lerTexto flags binary content instead of rendering it', async () => {
    const r = await previa.lerTexto([{ size: 6, msgId: 4 }], () => (async function* () { yield Buffer.from([1, 2, 0, 4, 5, 6]); })());
    assert.strictEqual(r.binario, true);
    assert.strictEqual(r.texto, '');
  });

  await ok('lerTexto rejects a file with no readable parts', async () => {
    await assert.rejects(() => previa.lerTexto([], () => (async function* () {})()), /no content/i);
  });

  console.log(`\n${n} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
