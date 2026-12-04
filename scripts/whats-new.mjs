const heading = "## What's new?";
const noUserChanges = 'Нет пользовательских изменений';
const markdownHeading = /^ {0,3}#{1,6}(?:[ \t]|$)/u;
const closingReference = /^\s*(?:close[sd]?|fix(?:es|ed)?|resolve[sd]?)\s+#(?:[1-9]\d*\b|<[^>]+>)/iu;
const openingFence = /^ {0,3}(`{3,}|~{3,})/u;
const closingFence = /^ {0,3}(`{3,}|~{3,})[ \t]*$/u;

/** @param {string} body */
function* visibleLines(body) {
  let fence = '';
  let inComment = false;
  for (const rawLine of body.split(/\r?\n/u)) {
    if (fence) {
      if (closingFence.exec(rawLine)?.[1].startsWith(fence)) {
        fence = '';
      }
      continue;
    }

    fence = inComment ? '' : (openingFence.exec(rawLine)?.[1] ?? '');
    if (fence) {
      continue;
    }

    let remaining = rawLine;
    let line = '';
    while (remaining) {
      const marker = inComment ? '-->' : '<!--';
      const index = remaining.indexOf(marker);
      if (index === -1) {
        if (!inComment) {
          line += remaining;
        }
        break;
      }
      if (!inComment) {
        line += remaining.slice(0, index);
      }
      inComment = !inComment;
      remaining = remaining.slice(index + marker.length);
    }
    yield line;
  }
}

/**
 * @param {string | null | undefined} body
 * @returns {{ kind: 'missing' } | { kind: 'invalid' } | { kind: 'skip' } | { kind: 'notes', text: string }}
 */
export function readWhatsNew(body) {
  const lines = [...visibleLines(body ?? '')];
  const firstHeading = lines.findIndex((line) => line.trimEnd() === heading);
  if (firstHeading === -1) {
    return { kind: 'missing' };
  }

  const section = lines.slice(firstHeading + 1);
  if (section.some((line) => line.trimEnd() === heading)) {
    return { kind: 'invalid' };
  }

  const boundary = section.findIndex((line) => markdownHeading.test(line) || closingReference.test(line));
  const contents = boundary === -1 ? section : section.slice(0, boundary);
  const text = contents.join('\n').trim();
  if (text === noUserChanges) {
    return { kind: 'skip' };
  }
  if (!/[\p{L}\p{N}]/u.test(text) || contents.some((line) => line.trim() === noUserChanges)) {
    return { kind: 'invalid' };
  }
  return { kind: 'notes', text };
}
