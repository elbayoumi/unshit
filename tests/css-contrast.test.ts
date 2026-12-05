import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.js';
import { BUILTIN_DETECTORS } from '../src/detectors/index.js';

function contrast(content: string) {
  const detector = BUILTIN_DETECTORS.find((item) => item.id === 'css/contrast');
  assert.ok(detector, 'contrast rule registered');
  return detector.detect({
    rootDir: '.', config: DEFAULT_CONFIG,
    files: [{ absPath: '/t/inbox.css', relPath: 'inbox.css', ext: '.css', content, lines: content.split('\n') }],
  });
}

function pair(fg: string, bg: string, role = 'text') {
  return `:root {
  /* unshit-contrast: ${role} --ink --surface */
  --ink: ${fg};
  --surface: ${bg};
}`;
}

test('warns on an explicit low-contrast pair with source location and evidence', () => {
  const [warning, ...rest] = contrast(pair('#777', '#fff'));
  assert.equal(rest.length, 0);
  assert.equal(warning?.severity, 'warn');
  assert.equal(warning?.file, 'inbox.css');
  assert.equal(warning?.span.line, 2);
  assert.equal(warning?.span.endLine, 4);
  assert.equal(warning?.evidence, '--ink #777 on --surface #fff');
  assert.match(warning?.message ?? '', /4\.48:1.*4\.5:1/);
});

test('uses unrounded AA decisions and the selected AA threshold', () => {
  assert.equal(contrast(pair('#767676', '#ffffff')).length, 0);
  assert.equal(contrast(pair('#777777', '#ffffff')).length, 1);
  // 4.4973575:1 rounds to 4.50:1, but is still below AA.
  assert.match(contrast(pair('#3d6bf9', '#ffffff'))[0]?.message ?? '', /4\.50:1.*below/);
  assert.equal(contrast(pair('#000', '#fff', 'ui')).length, 0);
  assert.equal(contrast(pair('#949494', '#fff', 'ui')).length, 0);
  assert.equal(contrast(pair('#959595', '#fff', 'ui')).length, 1);
  assert.equal(contrast(pair('#959595', '#fff', 'large-text')).length, 1);
});

test('unsupported, malformed, absent and duplicate values are explicitly not assessed', () => {
  for (const css of [
    pair('transparent', '#fff'), pair('#7777', '#fff'), pair('#777777fe', '#fff'),
    pair('var(--color)', '#fff'), pair('#ggg', '#fff'), pair('#777', '#fff', 'wrong'),
    pair('#777', '#fff').replace('--surface: #fff;', ''),
    pair('#777', '#fff').replace('--surface: #fff;', '--surface: #fff; --surface: #000;'),
  ]) {
    const findings = contrast(css);
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.severity, 'info');
    assert.match(findings[0]?.message ?? '', /not assessed/i);
  }
});

test('never infers a pair, matches outside its selector, or treats a string as an annotation', () => {
  assert.deepEqual(contrast('.a { color: #777; background: #fff; }'), []);
  assert.deepEqual(contrast('.a { content: "/* unshit-contrast: text --ink --surface */"; }'), []);
  const [info] = contrast('.a { /* unshit-contrast: text --ink --surface */ --ink: #777; } .b { --surface: #fff; }');
  assert.equal(info?.severity, 'info');
  assert.deepEqual(contrast(pair('#000f', '#ffffffff')), []);
});
