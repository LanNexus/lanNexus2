/**
 * Pure avatar option helpers for AvatarPicker.
 *
 * The picker has two modes:
 * - self: edit the logged-in user's avatar, seeded from their profile.
 * - non-self: edit another user's avatar, seeded from the edited user's name
 *   and never from the logged-in user.
 */

export interface AvatarOptions {
  seed: string;
  backgroundColor: string;
  backgroundType: string;
  skinColor: string;
  clothing: string;
  clothesColor: string;
  top: string;
  hairColor: string;
  eyebrows: string;
  eyes: string;
  mouth: string;
  accessories: string;
  accessoriesProbability: number;
  accessoriesColor: string;
  facialHair: string;
  facialHairProbability: number;
  facialHairColor: string;
  flip: boolean;
}

/** The subset of the auth user that avatar defaults are seeded from. */
export interface AvatarSeedUser {
  displayName?: string | null;
  email?: string | null;
  avatarOptions?: Record<string, unknown> | null;
}

// ---------------------------------------------------------------------------
// Curated color palettes for randomize / presets
// ---------------------------------------------------------------------------
export const BG_COLORS = ['b6e3f4', 'd1d4f9', 'ffd5dc', 'ffdfbf', 'c0aede', 'ffffff', 'f0f0f0', '27465c', '4a2c5e'] as const;
export const SKIN_COLORS = ['ae5d29', 'd08b5b', 'f8d5c2', 'f5c9a8', 'c68642', '8d5524', '613a1f'] as const;
export const HAIR_COLORS = ['2c130c', '4a2c1a', '724133', 'a55728', 'b58143', 'd6b370', 'e8e1e1', 'f5f5dc', '541106'] as const;
export const CLOTHES_COLORS = ['262e33', '65c9ff', '5199e4', '25557c', '929591', '5e5e5e', 'e9e9e9', 'f79f1c', 'e6475a'] as const;
export const FACIAL_HAIR_COLORS = ['2c130c', '4a2c1a', '724133', 'a55728', 'b58143', 'd6b370', 'e8e1e1'] as const;

export function randomFrom<T>(arr: readonly T[]): T {
  return arr[Math.floor(Math.random() * arr.length)]!;
}

/**
 * Build default avatar options. The seed comes from `seedOverride`, then the
 * auth user's display name, then their email, then the literal "user".
 */
export function defaultOptions(seedOverride?: string, user?: AvatarSeedUser | null): AvatarOptions {
  const seed = seedOverride || user?.displayName || user?.email || 'user';
  return {
    seed,
    backgroundColor: randomFrom(BG_COLORS),
    backgroundType: 'solid',
    skinColor: randomFrom(SKIN_COLORS),
    clothing: 'blazerAndShirt',
    clothesColor: randomFrom(CLOTHES_COLORS),
    top: 'shortWaved',
    hairColor: randomFrom(HAIR_COLORS),
    eyebrows: 'default',
    eyes: 'default',
    mouth: 'smile',
    accessories: 'blank',
    accessoriesProbability: 0,
    accessoriesColor: '262e33',
    facialHair: 'blank',
    facialHairProbability: 0,
    facialHairColor: randomFrom(FACIAL_HAIR_COLORS),
    flip: false,
  };
}

/**
 * Resolve the options a picker should start with.
 *
 * In self mode the logged-in user's saved options win over defaults seeded from
 * their profile. In non-self mode the edited user's saved options win over
 * defaults seeded from `seedName` (falling back to "user"), and the auth user
 * is never consulted.
 */
export function resolveInitialOptions(input: {
  self: boolean;
  user?: AvatarSeedUser | null;
  initialOptions?: Record<string, unknown> | null;
  seedName?: string | null;
}): AvatarOptions {
  if (input.self) {
    const saved = input.user?.avatarOptions ?? undefined;
    return saved
      ? ({ ...defaultOptions(undefined, input.user), ...saved } as AvatarOptions)
      : defaultOptions(undefined, input.user);
  }
  const base = defaultOptions(input.seedName || 'user', input.user);
  const saved = input.initialOptions ?? undefined;
  return saved ? ({ ...base, ...saved } as AvatarOptions) : base;
}

/**
 * Whether the picker should render its save action. Non-self pickers only show
 * it when a save handler was provided, otherwise saving would fall back to the
 * logged-in user's own profile.
 */
export function shouldShowAvatarActions(input: {
  self: boolean;
  hideActions?: boolean;
  saveHandler?: ((avatarOptions: Record<string, unknown>) => Promise<void>) | null;
}): boolean {
  return !input.hideActions && (input.self || !!input.saveHandler);
}
