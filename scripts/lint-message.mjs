/** @import {LintOutcome, LintRuleOutcome} from '@commitlint/types' */

import { fileURLToPath } from 'node:url';

import lint from '@commitlint/lint';
import load from '@commitlint/load';

import commitlintConfiguration from '../commitlint.config.mjs';

const configuration = load({}, { cwd: fileURLToPath(new URL('../', import.meta.url)) });

/**
 * @param {string} message
 * @returns {Promise<LintOutcome>}
 */
export const lintMessage = async (message) => {
  if (message.trim().length === 0) {
    return {
      input: message,
      valid: false,
      errors: [
        { name: 'header-empty', message: 'a commit message is required', level: 2, valid: false }
      ],
      warnings: []
    };
  }
  const { rules, plugins, ignores, defaultIgnores: shouldUseDefaultIgnores } = await configuration;
  return await lint(message, rules, {
    parserOpts: commitlintConfiguration.parserPreset.parserOpts,
    plugins,
    ...(ignores === undefined ? {} : { ignores }),
    ...(shouldUseDefaultIgnores === undefined ? {} : { defaultIgnores: shouldUseDefaultIgnores })
  });
};

/**
 * @param {{ errors: readonly LintRuleOutcome[], warnings: readonly LintRuleOutcome[] }} report
 * @returns {void}
 */
export const reportProblems = (report) => {
  for (const { name, message } of [...report.errors, ...report.warnings]) {
    console.error(`  ${name}: ${message}`);
  }
};
