'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { validateSettingsPatch, publicSettings } = require('../lib/settingsSchema');

test('unknown settings keys are rejected', () => {
  const r = validateSettingsPatch({ madeUpKey: 1 });
  assert.equal(r.ok, false);
  assert.match(r.error, /unknown settings key: madeUpKey/);
});

test('valid boolean/string/enum patches pass', () => {
  const r = validateSettingsPatch({
    theme: 'dark',
    fontSize: 'M',
    sendWithEnter: true,
    startPage: 'new',
    defaultModel: 'openrouter/auto',
    autoTitle: false,
    titleModel: 'gpt',
    flintRoot: '',
    pythonPath: '/usr/bin/python3',
    pinnedModels: ['a', 'b'],
    hiddenProviders: ['OpenRouter'],
    skillFolders: [],
  });
  assert.equal(r.ok, true);
  assert.deepEqual(r.value.theme, 'dark');
});

test('enum out of range rejected', () => {
  assert.equal(validateSettingsPatch({ theme: 'septa' }).ok, false);
  assert.equal(validateSettingsPatch({ fontSize: 'XL' }).ok, false);
  assert.equal(validateSettingsPatch({ startPage: 'nowhere' }).ok, false);
});

test('number out-of-range and wrong-type rejected', () => {
  let r = validateSettingsPatch({ defaultParams: { temperature: 5 } });
  assert.equal(r.ok, false);
  r = validateSettingsPatch({ defaultParams: { top_p: 1.5 } });
  assert.equal(r.ok, false);
  r = validateSettingsPatch({ defaultParams: { temperate: 0.5 } }); // unknown sub-key
  assert.equal(r.ok, false);
  r = validateSettingsPatch({ defaultParams: { max_tokens: 3.5 } }); // non-integer
  assert.equal(r.ok, false);
  // wrong type
  r = validateSettingsPatch({ sendWithEnter: 'yes' });
  assert.equal(r.ok, false);
  r = validateSettingsPatch({ budget: { monthlyUsd: 'ten' } });
  assert.equal(r.ok, false);
});

test('valid ranges pass', () => {
  const r = validateSettingsPatch({
    defaultParams: { temperature: 0.7, top_p: 0.9, max_tokens: 2048, reasoning: 'high' },
    budget: { monthlyUsd: 20, warnAt: 0.5, hardStop: true },
    profile: { name: 'Dev', about: 'x', responseStyle: 'concise' },
  });
  assert.equal(r.ok, true);
});

test('budget monthlyUsd allows null', () => {
  const r = validateSettingsPatch({ budget: { monthlyUsd: null, warnAt: 0.8, hardStop: false } });
  assert.equal(r.ok, true);
});

test('skillFolders requires non-empty absolute paths', () => {
  const r = validateSettingsPatch({ skillFolders: ['relative/path'] });
  assert.equal(r.ok, false);
  const ok = validateSettingsPatch({ skillFolders: ['/abs/one'] });
  assert.equal(ok.ok, true);
});

test('publicSettings never includes apiKey', () => {
  const pub = publicSettings({ apiKey: 'super-secret-123', theme: 'light', budget: { monthlyUsd: 5 } });
  assert.ok(!JSON.stringify(pub).includes('super-secret-123'));
  assert.equal(pub.apiKey, undefined);
  assert.equal(pub.theme, 'light');
});

test('publicSettings returns a plain object with only known keys', () => {
  const pub = publicSettings({ apiKey: 'x', madeUpKey: 'y', theme: 'dark' });
  assert.equal(pub.madeUpKey, undefined);
  assert.equal(pub.theme, 'dark');
});