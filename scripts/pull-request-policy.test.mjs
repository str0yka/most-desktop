import assert from 'node:assert/strict';
import test from 'node:test';

import { checkPullRequest } from './pull-request-policy.mjs';
import { readWhatsNew } from './whats-new.mjs';

const heading = "## What's new?";
const skip = 'Нет пользовательских изменений';

test('reads the release note and stops at the next heading or closing reference', () => {
  const note = '- Shows connection errors.\n- Preserves server selection.';
  const expected = { kind: 'notes', text: note };
  assert.deepEqual(readWhatsNew(`${heading}\r\n\r\n${note.replaceAll('\n', '\r\n')}\r\n\r\n## Verification\r\nPassed`), expected);
  assert.deepEqual(readWhatsNew(`${heading}\n\n${note}\n\nCloses #12`), expected);
});

test('reads only a visible section', () => {
  const examples = [
    `<!--\n${heading}\nHidden annotation\n-->`,
    ['```markdown', heading, '<!-- Example', '```'].join('\n'),
    ['~~~markdown', heading, 'Fenced example', '~~~~'].join('\n'),
  ].join('\n\n');
  assert.deepEqual(readWhatsNew(examples), { kind: 'missing' });
  assert.deepEqual(
    readWhatsNew(`${examples}\n\n${heading}\n<!-- Instruction. --> One change. <!-- editor note. -->\n\nCloses #12`),
    { kind: 'notes', text: 'One change.' },
  );
});

test('rejects empty or repeated release-note sections', () => {
  const invalidSections = [
    '   ',
    '<!-- Add a user-facing note. -->',
    'Closes #12',
    'Closes #<номер>',
    '## Verification\nLooks good.',
    ['```', 'Sample note', '```'].join('\n'),
    `One change.\n\n${heading}\nAnother change.`,
  ];
  assert.deepEqual(readWhatsNew(null), { kind: 'missing' });
  for (const section of invalidSections) {
    assert.deepEqual(readWhatsNew(`${heading}\n\n${section}`), { kind: 'invalid' }, section);
  }
});

test('accepts the exact skip marker as the sole content', () => {
  assert.deepEqual(readWhatsNew(`${heading}\n\n${skip}\n\nCloses #12`), { kind: 'skip' });
  assert.deepEqual(readWhatsNew(`${heading}\n\n${skip}\n\nOne change.`), { kind: 'invalid' });
});

const validPullRequest = {
  head: { ref: 'issue/12-connection-status' },
  title: 'issue/12-connection-status 🌉 fix(ui): show connection errors',
  body: `${heading}\nShows connection errors.\n\nCloses #12`,
};

test('requires a valid notes section when checking a pull request', async () => {
  assert.deepEqual(await checkPullRequest(validPullRequest), []);
  assert.deepEqual(await checkPullRequest({ ...validPullRequest, body: `${heading}\n${skip}\n\nCloses #12` }), []);
  for (const body of ['Closes #12', `${heading}\n<!-- Fill this in. -->\n\nCloses #12`]) {
    const errors = await checkPullRequest({ ...validPullRequest, body });
    assert.equal(errors.length, 1);
    assert.match(errors[0], /What's new\?/u);
  }
});

test('keeps the existing branch, title, and linked issue checks', async () => {
  const errors = await checkPullRequest({
    head: { ref: 'issue/12-connection-status' },
    title: 'main 🌉 doc: invalid type',
    body: `${heading}\nOne change.\n\nCloses #29`,
  });
  assert.ok(errors.some((error) => error.includes('source branch as the prefix')));
  assert.ok(errors.some((error) => error.includes('type must be one of')));
  assert.ok(errors.some((error) => error.includes('Closes #12')));

  const invalidBranch = await checkPullRequest({ ...validPullRequest, head: { ref: 'wrong-branch' } });
  assert.ok(invalidBranch.some((error) => error.includes('issue/<number>-<lowercase-kebab-slug> source branch')));
});
