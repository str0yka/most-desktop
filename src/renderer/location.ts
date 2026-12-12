import type { Server } from '../shared/vpn';

const graphemes = new Intl.Segmenter('en', { granularity: 'grapheme' });
const regionNames = new Intl.DisplayNames('en', { type: 'region', fallback: 'none' });
const emoji = /\p{RGI_Emoji}|\p{Emoji_Presentation}|[0-9#*]\u20e3/v;
const regionalFlag = /^\p{RGI_Emoji_Flag_Sequence}$/v;

export function serverLocation(name: string) {
  for (const { segment, index } of graphemes.segment(name)) {
    if (!emoji.test(segment) || segment.includes('\uFE0E')) continue;
    if (!regionalFlag.test(segment)) break;

    const country = Array.from(segment, (letter) =>
      String.fromCharCode(letter.codePointAt(0)! - 0x1F1E6 + 65)).join('');
    const text = (name.slice(0, index) + name.slice(index + segment.length)).trim();
    return { name: text, country };
  }
  return { name };
}

export function serverProtocol({ protocol, transport, security }: Server) {
  const network = transport?.trim().toUpperCase();
  return [protocol?.trim().toUpperCase(), network === 'RAW' ? 'TCP' : network, security?.trim().toUpperCase()]
    .filter(Boolean).join(' / ');
}

export { regionNames };
