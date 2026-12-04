import { expect, test } from 'bun:test';
import { parseMinecraftFormatting } from '../src/utils/minecraft-format';

test('Minecraft colors apply in order and reset formatting', () => {
  expect(parseMinecraftFormatting('plain \u00a77gray \u00a76gold\u00a7l bold\u00a7cr ed\u00a7r plain')).toEqual([
    { text: 'plain ' },
    { text: 'gray ', color: '#aaaaaa' },
    { text: 'gold', color: '#ffaa00' },
    { text: ' bold', color: '#ffaa00', bold: true },
    { text: 'r ed', color: '#ff5555' },
    { text: ' plain' },
  ]);
  expect(parseMinecraftFormatting('\u00a77\u00a76gold')).toEqual([{ text: 'gold', color: '#ffaa00' }]);
});

test('Minecraft styles combine and unknown codes and markup remain text', () => {
  expect(parseMinecraftFormatting('\u00a7Lbold\u00a7o italic\u00a7n under\u00a7m strike\u00a7r <img> \u00a7z')).toEqual([
    { text: 'bold', bold: true },
    { text: ' italic', bold: true, italic: true },
    { text: ' under', bold: true, italic: true, underline: true },
    { text: ' strike', bold: true, italic: true, underline: true, strikethrough: true },
    { text: ' <img> \u00a7z' },
  ]);
  expect(parseMinecraftFormatting('')).toEqual([]);
});