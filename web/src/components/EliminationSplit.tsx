import type { EliminationCounts } from '../types';

interface EliminationSplitProps {
  counts: EliminationCounts;
  className?: string;
}

/** Compact "2 real · 5 bots" (plus NPC count when present) breakdown. */
export function EliminationSplit({ counts, className }: EliminationSplitProps) {
  return (
    <span className={`elim-split${className ? ` ${className}` : ''}`}>
      <span className="split-real">{counts.real} real</span>
      <span className="split-sep" aria-hidden="true">
        ·
      </span>
      <span className="split-bot">
        {counts.bots} {counts.bots === 1 ? 'bot' : 'bots'}
      </span>
      {counts.npcs > 0 && (
        <>
          <span className="split-sep" aria-hidden="true">
            ·
          </span>
          <span className="split-npc">
            {counts.npcs} {counts.npcs === 1 ? 'NPC' : 'NPCs'}
          </span>
        </>
      )}
    </span>
  );
}
