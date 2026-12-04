/** @import {SyncRule, UserConfig} from '@commitlint/types' */

import {
  branchPattern,
  breakingHeaderPattern,
  headerPattern,
  readBranchPrefix
} from './scripts/commit-policy.mjs';

/** @type {SyncRule} */
const hasBranchPrefix = ({ header }) => [
  branchPattern.test(readBranchPrefix(header ?? '') ?? ''),
  'start with "main 🌉 " or "issue/<number>-<lowercase-kebab-slug> 🌉 "'
];

/** @satisfies {UserConfig} */
const configuration = {
  extends: ['@commitlint/config-conventional'],
  defaultIgnores: false,
  parserPreset: {
    name: 'vpn-client',
    parserOpts: {
      headerPattern,
      headerCorrespondence: ['type', 'scope', 'subject'],
      breakingHeaderPattern,
      noteKeywords: ['BREAKING CHANGE', 'BREAKING-CHANGE'],
      issuePrefixes: ['#']
    }
  },
  plugins: [{ rules: { 'branch-prefix': hasBranchPrefix } }],
  rules: {
    'branch-prefix': [2, 'always'],
    'header-max-length': [2, 'always', 100],
    'header-trim': [2, 'always'],
    'subject-case': [0],
    'breaking-change-exclamation-mark': [0]
  }
};

export default configuration;
