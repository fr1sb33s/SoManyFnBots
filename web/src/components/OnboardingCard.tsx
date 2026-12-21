import { FolderOpen, Bot, ShieldCheck, Trophy, Upload } from 'lucide-react';
import { useMatches } from '../lib/MatchesContext';
import { FilePath } from './FilePath';

/**
 * First-run card shown when the library has no matches yet. Explains the one
 * action that matters (import a replay) and where Fortnite stores them.
 */
export function OnboardingCard() {
  const { pickFiles } = useMatches();

  return (
    <section className="empty-card">
      <div className="empty-icon" aria-hidden="true">
        <Upload size={28} />
      </div>
      <h2>Drop your Fortnite replays here</h2>
      <p>
        Drag in one or more <code>.replay</code> files, or pick them from Fortnite&apos;s Demos folder. So Many Fn Bots decodes
        each match locally in about a second and shows you exactly who was in the lobby.
      </p>

      <div className="empty-actions">
        <button type="button" className="btn btn-primary btn-lg" onClick={pickFiles}>
          <FolderOpen size={18} aria-hidden="true" />
          Choose replays
        </button>
        <span className="muted">.replay files only · up to 250 MB each</span>
      </div>

      <div className="path-grid">
        <div className="path-card">
          <span className="path-os">Windows</span>
          <FilePath path="%LOCALAPPDATA%\FortniteGame\Saved\Demos" />
        </div>
        <div className="path-card">
          <span className="path-os">macOS</span>
          <FilePath path="~/Library/Application Support/Epic/FortniteGame/Saved/Demos" />
        </div>
      </div>

      <ul className="empty-features">
        <li>
          <Bot size={16} aria-hidden="true" />
          Bots vs real players in every lobby
        </li>
        <li>
          <Trophy size={16} aria-hidden="true" />
          Placements, eliminations and match stats
        </li>
        <li>
          <ShieldCheck size={16} aria-hidden="true" />
          Decoded on your machine — nothing leaves it
        </li>
      </ul>
    </section>
  );
}
