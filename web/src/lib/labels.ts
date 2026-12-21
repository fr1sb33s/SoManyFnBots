import type { EliminationVictimKind } from '../types';

/** Shared labels for the real/bot/NPC classification used by lobby, eliminations and eliminators. */
export const PLAYER_KIND_LABEL: Record<EliminationVictimKind, string> = {
  real: 'Real player',
  bot: 'Bot',
  npc: 'NPC',
};
