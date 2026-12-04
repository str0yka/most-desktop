export const branchPattern = /^(?:main|issue\/[1-9]\d*-[a-z0-9]+(?:-[a-z0-9]+)*)$/u;

export const headerPattern = /^\S+ 🌉 (\w+)(?:\(([^)\r\n]+)\))?!?: (.+)$/u;
export const breakingHeaderPattern = /^\S+ 🌉 (\w+)(?:\(([^)\r\n]+)\))?!: (.+)$/u;

/**
 * @param {string} header
 * @returns {string | null}
 */
export const readBranchPrefix = (header) => /^(\S+) 🌉 /u.exec(header)?.[1] ?? null;

/**
 * @param {string} message
 * @param {string | null} branch
 * @returns {string}
 */
export const prefixCommitMessage = (message, branch) => {
  const lines = message.split(/\r?\n/u);
  const headerIndex = lines.findIndex((line) => line.trim().length > 0 && !line.startsWith('#'));
  const header = lines[headerIndex];

  if (header !== undefined && readBranchPrefix(header) !== null) {
    return message;
  }
  if (!branchPattern.test(branch ?? '')) {
    throw new Error('use main or issue/<number>-<lowercase-kebab-slug> before committing');
  }
  if (header === undefined) {
    return `${branch} 🌉 \n${message}`;
  }
  lines[headerIndex] = `${branch} 🌉 ${header}`;
  return lines.join('\n');
};
