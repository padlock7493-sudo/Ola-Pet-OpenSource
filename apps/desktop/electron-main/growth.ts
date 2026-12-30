/**
 * 成长规则：积分从 Lv.0 起算，每六级折算为月亮，每六个月亮折算为太阳。
 * Growth rules: XP starts at Lv.0; six levels form a moon and six moons form a sun.
 */
export type GrowthRank = {
  suns: number;
  moons: number;
  stars: number;
  emptyStars: number;
};

export type GrowthProgress = {
  totalXp: number;
  level: number;
  currentXp: number;
  requiredXp: number;
  rank: GrowthRank;
};

const levelsPerMoon = 6;
const moonsPerSun = 6;
const levelsPerSun = levelsPerMoon * moonsPerSun;

export function requiredXpForNextLevel(level: number): number {
  const safeLevel = Math.max(0, Math.floor(level));
  return 500 + safeLevel * 100;
}

export function calculateLevel(totalXp: number): number {
  let remaining = Math.max(0, Math.floor(totalXp));
  let level = 0;

  while (remaining >= requiredXpForNextLevel(level)) {
    remaining -= requiredXpForNextLevel(level);
    level += 1;
  }

  return level;
}

export function levelStartXp(level: number): number {
  const completedLevels = Math.max(0, Math.floor(level));
  return completedLevels * 500 + 50 * completedLevels * Math.max(0, completedLevels - 1);
}

export function rankForLevel(level: number): GrowthRank {
  const safeLevel = Math.max(0, Math.floor(level));

  return {
    suns: Math.floor(safeLevel / levelsPerSun),
    moons: Math.floor((safeLevel % levelsPerSun) / levelsPerMoon),
    stars: safeLevel % levelsPerMoon,
    emptyStars: safeLevel < levelsPerMoon - 1 ? 1 : 0
  };
}

export function growthForTotalXp(totalXp: number): GrowthProgress {
  const safeTotalXp = Math.max(0, Math.floor(totalXp));
  const level = calculateLevel(safeTotalXp);

  return {
    totalXp: safeTotalXp,
    level,
    currentXp: safeTotalXp - levelStartXp(level),
    requiredXp: requiredXpForNextLevel(level),
    rank: rankForLevel(level)
  };
}
