import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.js';
import { runScan } from '../src/core/scanner.js';

const rule = 'express/router-parent-param';
async function scan(tree: Record<string, string>) {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-router-fixture-'));
  try {
    for (const [rel, source] of Object.entries(tree)) {
      const file = join(dir, rel);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, source);
    }
    return (await runScan(dir, DEFAULT_CONFIG, [], { noCache: true })).findings.filter((f) => f.ruleId === rule);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function commonJsRouter(routerOptions = '', route = '/', mount = '/accounts/:account_id/items') {
  return [
    'const express = require("express");',
    'const { list: listItems } = require("../controllers/list.controller");',
    'const router = express.Router();',
    'if (flags.items) {',
    '  const child = express.Router(' + routerOptions + ');',
    '  child.get(' + JSON.stringify(route) + ', listItems);',
    '  router.use(' + JSON.stringify(mount) + ', child);',
    '}',
    'module.exports = router;',
  ].join('\n');
}
const controller = [
  'const list = async (req, res) => {',
  '  const { account_id } = req.params;',
  '  return res.json({ account_id });',
  '};',
  'module.exports = { list };',
].join('\n');

test('advises on an aliased CJS controller and child router inside a feature block', async () => {
  const findings = await scan({
    'routes/main.js': commonJsRouter(),
    'controllers/list.controller.js': controller,
  });
  assert.equal(findings.length, 1);
  assert.equal(findings[0]!.file, 'routes/main.js');
  assert.equal(findings[0]!.span.line, 7);
  assert.equal(findings[0]!.severity, 'info');
  assert.equal(findings[0]!.fixability, 'manual');
  assert.match(findings[0]!.message, /account_id.*mergeParams/);
});

test('detects an explicit false option and named TypeScript handler with bracket access', async () => {
  const findings = await scan({
    'routes.ts': [
      'import express, { Router } from "express";',
      'import { answer as handler } from "./handler";',
      'const app = express(); const child = Router({ mergeParams: false });',
      'child.get("/", handler); app.use("/users/:user_id", child);',
    ].join('\n'),
    'handler.ts': 'export const answer = (request, res) => res.json(request.params["user_id"]);',
  });
  assert.equal(findings.length, 1);
  assert.match(findings[0]!.message, /user_id.*mergeParams/);
});

test('skips mergeParams true, uncertain options, parameters owned by the child, and ambiguous patterns', async () => {
  const negatives = [
    commonJsRouter('{ mergeParams: true }'),
    commonJsRouter('{ ...unknownOptions }'),
    commonJsRouter('{ mergeParams: enabled }'),
    commonJsRouter('', '/:account_id'),
    commonJsRouter('', '/', '/accounts'),
    commonJsRouter('', '/', '/accounts/:account_id?'),
    commonJsRouter().replace('child.get', 'child.use(provideParams); child.get'),
    commonJsRouter().replace('child.get("/", listItems)', 'child.get("/", middleware, listItems)'),
    commonJsRouter().replace('require("express")', 'require("some-router")'),
  ];
  for (const source of negatives) {
    assert.deepEqual(await scan({ 'routes/main.js': source, 'controllers/list.controller.js': controller }), []);
  }
});

test('does not infer a read from query, a nested callback, or an explicit parameter mutation', async () => {
  const negatives = [
    'res.json(req.query.account_id)',
    'other((req) => req.params.account_id)',
    'req.params.account_id = knownValue',
  ];
  for (const statement of negatives) {
    assert.deepEqual(await scan({
      'routes/main.js': commonJsRouter(),
      'controllers/list.controller.js': 'const list = (req, res) => { ' + statement + '; }; module.exports = { list };',
    }), []);
  }
});
