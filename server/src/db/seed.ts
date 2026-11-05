import { db } from './client';
import { users, games, playSessions } from './schema';
import { sql, inArray, eq } from 'drizzle-orm';

type AvatarOptions = Record<string, unknown>;

const BG_COLORS = ['b6e3f4', 'c0aede', 'd1d4f9', 'ffd5dc', 'ffdfbf'] as const;
const SKIN_COLORS = ['edb98a', 'f8d5c2', 'd08b5b', 'ae5d29', '614335'] as const;
const HAIR_COLORS = ['2c1b18', '4a312c', '71635a', 'b7a69e', 'd6b370', 'e8e1e1'] as const;
const CLOTHES_COLORS = ['264653', '2a9d8f', 'e76f51', 'f4a261', '606c38', 'bc6c25'] as const;
const CLOTHING_STYLES = ['blazerAndShirt', 'blazerAndSweater', 'collarAndSweater', 'graphicShirt', 'hoodie', 'overall', 'shirtCrewNeck'] as const;
const TOP_STYLES = ['shortWaved', 'shortCurly', 'shortStraight', 'shortFlat', 'dreads', 'fro', 'bob', 'bun'] as const;
const EYEBROWS = ['default', 'defaultNatural', 'flatNatural', 'raisedExcited'] as const;
const EYES = ['default', 'happy', 'surprised', 'squint', 'closed'] as const;
const MOUTHS = ['smile', 'serious', 'grimace', 'screamOpen', 'tongue'] as const;
const FACIAL_HAIR = ['blank', 'beardMedium', 'beardLight', 'moustacheFancy', 'moustacheMagnum'] as const;

function pick<T>(arr: readonly T[]): T {
  return arr[Math.floor(Math.random() * arr.length)]!;
}

function makeAvatarOptions(seed: string): AvatarOptions {
  return {
    seed,
    backgroundColor: pick(BG_COLORS),
    backgroundType: 'solid',
    skinColor: pick(SKIN_COLORS),
    clothing: pick(CLOTHING_STYLES),
    clothesColor: pick(CLOTHES_COLORS),
    top: pick(TOP_STYLES),
    hairColor: pick(HAIR_COLORS),
    eyebrows: pick(EYEBROWS),
    eyes: pick(EYES),
    mouth: pick(MOUTHS),
    accessories: 'blank',
    accessoriesProbability: 0,
    accessoriesColor: '262e33',
    facialHair: pick(FACIAL_HAIR),
    facialHairProbability: Math.random() > 0.4 ? 100 : 0,
    facialHairColor: pick(HAIR_COLORS),
    flip: false,
  };
}

const DISPLAY_NAMES = [
  'ShadowNinja', 'PixelQueen', 'ByteMe', 'TurboTank', 'LootGoblin',
  'CritHit', 'ManaStorm', 'FragOut', 'SilentScope', 'RollForInit',
  'CarryMe', 'TankPlease', 'HealzPlz', 'DPSMachine', 'NoScope360',
  'CamperSniper', 'RushBPlease', 'GGnoRe', 'LeeroyJ', 'PingOfDoom',
];

// Generate deterministic-ish emails
function email(name: string, i: number) {
  return `${name.toLowerCase()}${i}@lanparty.local`;
}

// Hash password with Argon2id (same config as auth system)
async function hashPassword(plain: string) {
  return Bun.password.hash(plain, {
    algorithm: 'argon2id',
    memoryCost: 19456,
    timeCost: 2,
  });
}

async function seed() {
  console.log('🌱 Starting seed...\n');

  // --- Clean existing seed data ---
  console.log('  Cleaning old seed data...');
  const existingSeedUsers = await db.select({ id: users.id }).from(users)
    .where(sql`email LIKE '%@lanparty.local'`);
  if (existingSeedUsers.length > 0) {
    await db.delete(playSessions).where(inArray(playSessions.userId, existingSeedUsers.map(u => u.id)));
    await db.delete(users).where(sql`email LIKE '%@lanparty.local'`);
  }
  console.log('  ✓ Cleaned\n');

  // --- Fetch existing games from the system ---
  const existingGames = await db.select({ id: games.id, name: games.name }).from(games);
  if (existingGames.length === 0) {
    throw new Error('No games in the database — add games before seeding users');
  }
  console.log(`  Found ${existingGames.length} games in system\n`);

  // --- Create users ---
  console.log(`  Creating ${DISPLAY_NAMES.length} users...`);
  const passwordHash = await hashPassword('password123');

  const userRecords = DISPLAY_NAMES.map((name, i) => ({
    email: email(name, i),
    passwordHash,
    displayName: name,
    role: 'user' as const,
    themeMode: 'dark' as const,
    avatarOptions: makeAvatarOptions(name),
    createdAt: new Date(),
    updatedAt: new Date(),
  }));

  await db.insert(users).values(userRecords);
  console.log(`  ✓ Created ${DISPLAY_NAMES.length} users (password: "password123")\n`);

  // Get inserted user IDs
  const insertedUsers = await db.select({ id: users.id, displayName: users.displayName }).from(users)
    .where(sql`email LIKE '%@lanparty.local'`);
  insertedUsers.sort((a, b) => a.id - b.id);

  // --- Create active play sessions for ALL users without one ---
  console.log('  Finding users without active sessions...');
  const allUsers = await db.select({ id: users.id, displayName: users.displayName }).from(users);
  const usersWithSessions = await db.select({ userId: playSessions.userId }).from(playSessions)
    .where(sql`ended_at IS NULL`);
  const activeIds = new Set(usersWithSessions.map(u => u.userId));
  const usersNeedingSessions = allUsers.filter(u => !activeIds.has(u.id));

  console.log(`  ${allUsers.length} total users, ${activeIds.size} already active, ${usersNeedingSessions.length} need sessions`);

  const now = Date.now();
  const sessionRecords = usersNeedingSessions.map((user) => {
    const game = existingGames[Math.floor(Math.random() * existingGames.length)]!;
    const startedMs = now - (5 * 60 * 1000 + Math.random() * 4 * 60 * 60 * 1000);
    return {
      gameId: game.id,
      userId: user.id,
      startedAt: new Date(startedMs),
      endedAt: null,
      createdAt: new Date(startedMs),
      updatedAt: new Date(startedMs),
    };
  });

  if (sessionRecords.length > 0) {
    await db.insert(playSessions).values(sessionRecords);
  }
  console.log(`  ✓ Created ${sessionRecords.length} active play sessions\n`);

  // --- Summary ---
  console.log('✅ Seed complete!\n');
  const gameNameCache = new Map<string, string>();
  for (const g of existingGames) gameNameCache.set(g.id, g.name);

  // Show all active players
  const allActive = await db.select({
    userId: playSessions.userId,
    displayName: users.displayName,
    gameId: playSessions.gameId,
    startedAt: playSessions.startedAt,
  }).from(playSessions)
    .leftJoin(users, eq(playSessions.userId, users.id))
    .where(sql`ended_at IS NULL`);

  console.log('All active players:');
  for (const row of allActive) {
    const gameName = gameNameCache.get(row.gameId) ?? 'Unknown';
    const minutes = Math.round((now - row.startedAt!.getTime()) / 60000);
    console.log(`  ${(row.displayName ?? 'Unknown').padEnd(15)} playing ${gameName.padEnd(22)} (${minutes}m ago)`);
  }
  console.log(`\nAll seed users have password: "password123"`);
  console.log('All seed emails: <name><i>@lanparty.local');
}

seed().then(() => {
  process.exit(0);
}).catch((err) => {
  console.error('❌ Seed failed:', err);
  process.exit(1);
});
