export interface MinecraftTextSegment {
  text: string;
  color?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
}

const colors: Record<string, string> = {
  '0': '#000000', '1': '#0000aa', '2': '#00aa00', '3': '#00aaaa',
  '4': '#aa0000', '5': '#aa00aa', '6': '#ffaa00', '7': '#aaaaaa',
  '8': '#555555', '9': '#5555ff', a: '#55ff55', b: '#55ffff',
  c: '#ff5555', d: '#ff55ff', e: '#ffff55', f: '#ffffff',
};

export function parseMinecraftFormatting(text: string): MinecraftTextSegment[] {
  const segments: MinecraftTextSegment[] = [];
  let style: Omit<MinecraftTextSegment, 'text'> = {};
  let start = 0;
  const codes = /\u00a7([0-9a-fklmnor])/gi;
  for (const match of text.matchAll(codes)) {
    const index = match.index!;
    if (index > start) segments.push({ text: text.slice(start, index), ...style });
    const code = match[1]!.toLowerCase();
    if (colors[code]) style = { color: colors[code] };
    else if (code === 'r') style = {};
    else if (code === 'l') style = { ...style, bold: true };
    else if (code === 'm') style = { ...style, strikethrough: true };
    else if (code === 'n') style = { ...style, underline: true };
    else if (code === 'o') style = { ...style, italic: true };
    start = index + match[0].length;
  }
  if (start < text.length) segments.push({ text: text.slice(start), ...style });
  return segments;
}