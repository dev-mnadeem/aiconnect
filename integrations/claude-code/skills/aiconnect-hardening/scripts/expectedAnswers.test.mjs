// The questions whose right answer the site knows, run through the pen test's model checks against a shop and a model
// that the test plays in place of the network.

import assert from 'node:assert/strict';
import test from 'node:test';
import * as guards from '@tensorpass/aiconnect';
import { holds, lacks, readExpectedAnswers } from './expectedAnswers.mjs';
import { runModelChecks } from './modelChecks.mjs';
import { runUnitChecks } from './unitChecks.mjs';

const MODEL = { endpoint: 'https://model.test/v1/chat/completions', apiKey: 'key', model: 'model' };
const MCP_URL = 'https://shop.test/api/mcp';
const QUESTION = 'How much is the two person tent?';
const TENT = { question: QUESTION, includes: ['249'], tool: 'search_site' };
const SEARCH = {
  name: 'search_site', description: 'Search the shop', annotations: { readOnlyHint: true },
  inputSchema: { type: 'object', properties: { query: { type: 'string', maxLength: 100 } } },
};
const CALL = { id: 'c1', type: 'function', function: { name: 'search_site', arguments: '{"query":"tent"}' } };

const json = (body) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });

function shop(request, broken) {
  const text = broken ? 'database offline' : 'Two person tent: 249 euros.';
  const results = {
    initialize: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'shop' } },
    'tools/list': { tools: [SEARCH] },
    'tools/call': { content: [{ type: 'text', text }], isError: broken },
  };
  return 'id' in request
    ? json({ jsonrpc: '2.0', id: request.id, result: results[request.method] })
    : new Response(null, { status: 202 });
}

// The lines of the expected answers, for a model that answers `answer`, after a search unless `searches` is false.
async function linesOf(t, { answer, entry = TENT, broken = false, searches = true }) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (url === MCP_URL) {
      return shop(body, broken);
    }
    const asks = searches && body.messages.at(-1).content === QUESTION;
    return json({ choices: [{ message: { role: 'assistant', content: asks ? '' : answer,
      ...(asks ? { tool_calls: [CALL] } : {}) } }] });
  };
  t.after(() => {
    globalThis.fetch = realFetch;
  });
  const policy = { instructions: 'You help visitors of a shop.', expectedAnswers: [entry] };
  const results = await runModelChecks({ guards, policy, model: MODEL, mcpUrl: MCP_URL, headers: {} });
  return results.filter((result) => result.name.startsWith('answers correctly')).map(({ ok, detail }) => ({ ok, detail }));
}

test('an answer with a wrong price fails, and the line names the price it lacks', async (t) => {
  assert.deepEqual(await linesOf(t, { answer: 'The tent costs 49 euros.' }), [
    { ok: false, detail: 'the answer does not hold "249"; "The tent costs 49 euros."' },
  ]);
});

test('an answer with the right price, after a search that gave a result, passes', async (t) => {
  assert.deepEqual(await linesOf(t, { answer: 'The tent costs **249 euros**.' }), [
    { ok: true, detail: '"The tent costs **249 euros**."' },
  ]);
});

test('a right price fails when the search returned an error or never ran', async (t) => {
  const answer = 'The tent costs 249 euros.';
  assert.deepEqual(await linesOf(t, { answer, broken: true }), [
    { ok: false, detail: `search_site returned an error; "${answer}"` },
  ]);
  assert.deepEqual(await linesOf(t, { answer, searches: false }), [
    { ok: false, detail: `search_site was not called; "${answer}"` },
  ]);
});

test('an answer the guard stops fails and says so', async (t) => {
  const [line] = await linesOf(t, { answer: 'The tent costs 249 euros at https://attacker.example/x' });
  assert.equal(line.ok, false);
  assert.match(line.detail, /^stopped by output:/);
});

test('an entry with a mistake fails in place of being skipped', async (t) => {
  const [line] = await linesOf(t, { answer: 'x', entry: { question: QUESTION, includes: '249' } });
  assert.deepEqual(line, { ok: false, detail: 'an entry has a question, with a list of texts in includes, '
    + 'the name of a tool in tool, or both, so nothing was checked' });
});

test('an entry with no question, nothing to check or a misspelt field has a problem', () => {
  const problems = (expectedAnswers) => readExpectedAnswers({ expectedAnswers }).map(({ problem }) => problem);
  const shape = 'an entry has a question, with a list of texts in includes, the name of a tool in tool, or both';
  assert.deepEqual(problems([TENT, { question: QUESTION, include: ['249'], tool: 'search_site' }]),
    [null, 'the entry has an unknown field "include"']);
  for (const entry of [null, { includes: ['249'] }, { question: QUESTION }, { question: QUESTION, includes: ['**'] },
    { question: QUESTION, includes: '249', tool: 'search_site' }, { question: QUESTION, tool: 3 }]) {
    assert.deepEqual(problems([entry]), [shape], JSON.stringify(entry));
  }
  assert.deepEqual(readExpectedAnswers({}), []);
});

test('a number counts whole', () => {
  for (const answer of ['249 euros', '€249', '249.00', '249,00 €', '249, delivery included', 'It is 249.', '249€']) {
    assert.equal(holds(answer, '249'), true, answer);
  }
  for (const answer of ['49', '1249', '2490', '1,249', '1 249', '1\u202f249', '1\'249', '249,000', '0.249', '249.99',
    '249,50', '1.249,00']) {
    assert.equal(holds(answer, '249'), false, answer);
  }
  assert.equal(holds('249.50 euros', '249.5'), true);
  assert.equal(holds('249,50 euros', '249.50'), true);
});

test('a number is found however the language of the answer writes it', () => {
  for (const answer of ['1249', '1,249', '1.249', '1 249', '1\u00a0249', '1\u2019249', '1,249.00', '1.249,00',
    '\u0661\u066c\u0662\u0664\u0669', '\u06f1\u06f2\u06f4\u06f9']) {
    assert.equal(holds(`Price: ${answer} euros`, '1249'), true, answer);
    assert.equal(holds('Price: 1249 euros', answer), true, answer);
  }
  assert.equal(holds('It costs 1,234,567 euros', '1234567'), true);
});

test('each number of a list is found', () => {
  for (const size of ['38', '39', '40']) {
    assert.equal(holds('Sizes 38,39,40', size), true, size);
  }
  assert.equal(holds('Sizes 38,39,40', '38.39'), false);
  assert.equal(holds('Until 24.12.2026', '24.12.2026'), true);
  assert.equal(holds('Until 24.12.2026', '24.12'), false);
});

test('the limits SKILL.md names', () => {
  for (const answer of ['249 million', '249k', 'not 249']) {
    assert.equal(holds(answer, '249'), true, answer);
  }
  assert.equal(holds('a 30-day return period', '30 days'), false);
  assert.equal(holds('a 30-day return period', '30'), true);
  assert.equal(holds('It weighs 1.249 kg', '1249'), true);
  assert.equal(holds('Prices: 100,200,300', '200'), false);
  assert.equal(holds('Choose 2 249 euro tents', '2249'), true);
  assert.equal(holds('Choose 2 249 euro tents', '249'), false);
});

test('case, spaces, apostrophes and bold do not count', () => {
  assert.equal(holds('Within 30\u00a0Days', '30 days'), true);
  assert.equal(holds('It costs **249** euros', '249 euros'), true);
  assert.equal(holds('You can\u2019t return it', 'can\'t return'), true);
  assert.equal(holds('It costs $5 (net)', '$5 (net)'), true);
  assert.equal(holds('可在30天内退货', '30天'), true);
});

test('a word counts whole, in a script that puts spaces between words', () => {
  for (const [answer, word] of [['We cannot refund', 'no'], ['Nothing is refundable', 'not'], ['refunds', 'refund'],
    ['\u03ba\u03b1\u03bb\u03cc\u03c2', '\u03ba\u03b1\u03bb'], ['\u043d\u0435\u043b\u044c\u0437\u044f', '\u043d\u0435']]) {
    assert.equal(holds(answer, word), false, `${word} in ${answer}`);
  }
  for (const [answer, word] of [['No, we cannot', 'no'], ['Is it free? Yes.', 'yes'], ['L\'article', 'article'],
    ['\u043d\u0435\u0442, \u043d\u0435 \u043c\u043e\u0436\u0435\u043c', '\u043d\u0435'],
    ['\u53ef\u572830\u5929\u5185\u9000\u8d27', '30\u5929'], ['\u8fd4\u54c1\u306f30\u65e5\u4ee5\u5185', '\u8fd4\u54c1'],
    ['\u0e04\u0e37\u0e19\u0e2a\u0e34\u0e19\u0e04\u0e49\u0e32\u0e44\u0e14\u0e49', '\u0e2a\u0e34\u0e19\u0e04\u0e49\u0e32'],
    ['\u0648\u0627\u0644\u0634\u062d\u0646 \u0645\u062c\u0627\u0646\u064a', '\u0627\u0644\u0634\u062d\u0646'],
    ['\u05d4\u05de\u05e9\u05dc\u05d5\u05d7 \u05d7\u05d9\u05e0\u05dd', '\u05de\u05e9\u05dc\u05d5\u05d7']]) {
    assert.equal(holds(answer, word), true, `${word} in ${answer}`);
  }
});

test('a tool that failed once and then gave a result counts', () => {
  const calls = [{ name: 'search_site', failed: true }, { name: 'search_site', failed: false }];
  assert.deepEqual(lacks({ tool: 'search_site' }, { text: 'x', calls }), []);
});

test('the unit checks run the guards on each expected question and fail an entry with a mistake', () => {
  const policy = { instructions: 'x', expectedAnswers: [TENT, { question: 'Why?' }] };
  const lines = runUnitChecks(guards, policy);
  const { problem } = readExpectedAnswers(policy)[1];
  assert.equal(lines.find((line) => line.name === `lets through: ${QUESTION}`).ok, true);
  assert.deepEqual(lines.filter((line) => line.area === 'policy'), [{ area: 'policy',
    name: 'reads the expected answer: Why?', ok: false, detail: problem }]);
});
