import { expect, test } from 'bun:test';
import {
  BG_COLORS,
  CLOTHES_COLORS,
  FACIAL_HAIR_COLORS,
  HAIR_COLORS,
  SKIN_COLORS,
  defaultOptions,
  resolveInitialOptions,
  shouldShowAvatarActions,
  type AvatarSeedUser,
} from '../src/utils/avatar-options';

function user(overrides: Partial<AvatarSeedUser> = {}): AvatarSeedUser {
  return { displayName: null, email: null, avatarOptions: null, ...overrides };
}

const ALL_KEYS = [
  'accessories',
  'accessoriesColor',
  'accessoriesProbability',
  'backgroundColor',
  'backgroundType',
  'clothesColor',
  'clothing',
  'eyebrows',
  'eyes',
  'facialHair',
  'facialHairColor',
  'facialHairProbability',
  'flip',
  'hairColor',
  'mouth',
  'seed',
  'skinColor',
  'top',
];

// ---------------------------------------------------------------------------
// defaultOptions: seed resolution and defaults
// ---------------------------------------------------------------------------

test('default options use the explicit seed over the auth user', () => {
  const options = defaultOptions('chosen', user({ displayName: 'Alice', email: 'alice@example.com' }));
  expect(options.seed).toBe('chosen');
});

test('default options seed from the auth display name when no override is given', () => {
  const options = defaultOptions(undefined, user({ displayName: 'Alice', email: 'alice@example.com' }));
  expect(options.seed).toBe('Alice');
});

test('default options seed from the auth email when the display name is null', () => {
  const options = defaultOptions(undefined, user({ displayName: null, email: 'alice@example.com' }));
  expect(options.seed).toBe('alice@example.com');
});

test('default options fall back to "user" when there is no auth user or name', () => {
  expect(defaultOptions(undefined, user()).seed).toBe('user');
  expect(defaultOptions(undefined, null).seed).toBe('user');
  expect(defaultOptions(undefined).seed).toBe('user');
});

test('an empty seed override falls back to the auth user rather than an empty seed', () => {
  expect(defaultOptions('', user({ displayName: 'Alice', email: 'alice@example.com' })).seed).toBe('Alice');
  expect(defaultOptions('', user({ email: 'alice@example.com' })).seed).toBe('alice@example.com');
  expect(defaultOptions('', user()).seed).toBe('user');
});

test('default options carry the fixed avatar defaults and every option key', () => {
  const options = defaultOptions('seed', user());
  expect(Object.keys(options).sort()).toEqual(ALL_KEYS);
  expect(options).toMatchObject({
    seed: 'seed',
    backgroundType: 'solid',
    clothing: 'blazerAndShirt',
    top: 'shortWaved',
    eyebrows: 'default',
    eyes: 'default',
    mouth: 'smile',
    accessories: 'blank',
    accessoriesProbability: 0,
    accessoriesColor: '262e33',
    facialHair: 'blank',
    facialHairProbability: 0,
    flip: false,
  });
});

test('randomized default colors stay within the curated palettes', () => {
  for (let i = 0; i < 25; i++) {
    const options = defaultOptions('seed', user());
    expect(BG_COLORS).toContain(options.backgroundColor);
    expect(SKIN_COLORS).toContain(options.skinColor);
    expect(CLOTHES_COLORS).toContain(options.clothesColor);
    expect(HAIR_COLORS).toContain(options.hairColor);
    expect(FACIAL_HAIR_COLORS).toContain(options.facialHairColor);
  }
});

// ---------------------------------------------------------------------------
// resolveInitialOptions: self mode
// ---------------------------------------------------------------------------

test('self mode merges saved options over defaults seeded from the auth user', () => {
  const saved = { seed: 'saved-seed', top: 'bob', eyes: 'happy', flip: true };
  const options = resolveInitialOptions({
    self: true,
    user: user({ displayName: 'Alice', email: 'alice@example.com', avatarOptions: saved }),
  });
  expect(options).toMatchObject(saved);
  expect(options.clothing).toBe('blazerAndShirt');
  expect(options.mouth).toBe('smile');
});

test('self mode with null saved options uses the auth user seed and defaults', () => {
  const options = resolveInitialOptions({
    self: true,
    user: user({ displayName: 'Alice', email: 'alice@example.com', avatarOptions: null }),
  });
  expect(options.seed).toBe('Alice');
  expect(options.top).toBe('shortWaved');
});

test('self mode with undefined saved options uses the auth user seed and defaults', () => {
  const options = resolveInitialOptions({
    self: true,
    user: user({ displayName: 'Alice', avatarOptions: undefined }),
  });
  expect(options.seed).toBe('Alice');
  expect(options.top).toBe('shortWaved');
});

test('self mode with no auth user falls back to the "user" seed', () => {
  const options = resolveInitialOptions({ self: true, user: null });
  expect(options.seed).toBe('user');
  expect(options.top).toBe('shortWaved');
});

test('self mode seeds from the auth email when the display name is null', () => {
  const options = resolveInitialOptions({
    self: true,
    user: user({ displayName: null, email: 'alice@example.com', avatarOptions: null }),
  });
  expect(options.seed).toBe('alice@example.com');
});

test('self mode ignores the seedName prop and reads the auth user', () => {
  const options = resolveInitialOptions({
    self: true,
    seedName: 'Ignored',
    user: user({ displayName: 'Alice', avatarOptions: null }),
  });
  expect(options.seed).toBe('Alice');
});

test('self mode treats an empty saved-options object as defaults', () => {
  const options = resolveInitialOptions({
    self: true,
    user: user({ displayName: 'Alice', avatarOptions: {} }),
  });
  expect(options.seed).toBe('Alice');
  expect(options.top).toBe('shortWaved');
});

// ---------------------------------------------------------------------------
// resolveInitialOptions: non-self mode
// ---------------------------------------------------------------------------

test('non-self mode merges initial options over defaults seeded from seedName', () => {
  const options = resolveInitialOptions({
    self: false,
    seedName: 'Player',
    initialOptions: { seed: 'saved-seed', top: 'bob', eyes: 'happy' },
    user: user({
      displayName: 'Admin',
      email: 'admin@example.com',
      avatarOptions: { seed: 'admin-seed', top: 'hat' },
    }),
  });
  expect(options).toMatchObject({ seed: 'saved-seed', top: 'bob', eyes: 'happy' });
  expect(options.clothing).toBe('blazerAndShirt');
});

test('non-self mode with null initial options uses defaults seeded from seedName', () => {
  const options = resolveInitialOptions({
    self: false,
    seedName: 'Player',
    initialOptions: null,
    user: user({ displayName: 'Admin', avatarOptions: { seed: 'admin-seed' } }),
  });
  expect(options.seed).toBe('Player');
  expect(options.top).toBe('shortWaved');
});

test('non-self mode with undefined initial options uses defaults seeded from seedName', () => {
  const options = resolveInitialOptions({
    self: false,
    seedName: 'Player',
    initialOptions: undefined,
  });
  expect(options.seed).toBe('Player');
  expect(options.top).toBe('shortWaved');
});

test('non-self mode ignores the auth user entirely', () => {
  const options = resolveInitialOptions({
    self: false,
    seedName: 'Player',
    initialOptions: null,
    user: user({
      displayName: 'Admin',
      email: 'admin@example.com',
      avatarOptions: { seed: 'admin-seed', top: 'hat', eyes: 'cry', flip: true },
    }),
  });
  expect(options.seed).toBe('Player');
  expect(options.top).toBe('shortWaved');
  expect(options.eyes).toBe('default');
  expect(options.flip).toBe(false);
});

test('non-self mode ignores the auth user when seedName is missing', () => {
  const options = resolveInitialOptions({
    self: false,
    user: user({
      displayName: 'Admin',
      email: 'admin@example.com',
      avatarOptions: { seed: 'admin-seed', top: 'hat' },
    }),
  });
  expect(options.seed).toBe('user');
  expect(options.top).toBe('shortWaved');
});

test('non-self mode falls back to "user" when seedName is null', () => {
  const options = resolveInitialOptions({
    self: false,
    seedName: null,
    initialOptions: null,
    user: user({ displayName: 'Admin', avatarOptions: { seed: 'admin-seed' } }),
  });
  expect(options.seed).toBe('user');
});

test('non-self mode falls back to "user" when seedName is an empty string', () => {
  const options = resolveInitialOptions({
    self: false,
    seedName: '',
    initialOptions: null,
    user: user({ displayName: 'Admin', avatarOptions: { seed: 'admin-seed' } }),
  });
  expect(options.seed).toBe('user');
});

test('non-self mode treats an empty saved-options object as defaults', () => {
  const options = resolveInitialOptions({
    self: false,
    seedName: 'Player',
    initialOptions: {},
  });
  expect(options.seed).toBe('Player');
  expect(options.top).toBe('shortWaved');
});

// ---------------------------------------------------------------------------
// shouldShowAvatarActions
// ---------------------------------------------------------------------------

test('avatar actions show for self by default', () => {
  expect(shouldShowAvatarActions({ self: true })).toBe(true);
  expect(shouldShowAvatarActions({ self: true, hideActions: false })).toBe(true);
});

test('hideActions always hides avatar actions', () => {
  expect(shouldShowAvatarActions({ self: true, hideActions: true })).toBe(false);
  expect(shouldShowAvatarActions({ self: false, hideActions: true, saveHandler: async () => {} })).toBe(false);
});

test('non-self avatar actions require a save handler', () => {
  expect(shouldShowAvatarActions({ self: false })).toBe(false);
  expect(shouldShowAvatarActions({ self: false, saveHandler: async () => {} })).toBe(true);
});
