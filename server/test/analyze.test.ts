import { describe, expect, it } from 'vitest';
import { buildMatch, formatPlaylist, parseRelease, sortSummaries, toSummary } from '../src/analyze.js';
import { makePlayer, makeRawPayload } from './helpers.js';

const meta = { sourceFile: 'match.replay', fileHash: 'abc123', now: '2026-01-16T10:00:00.000Z' };

describe('formatPlaylist', () => {
  it('recognises Zero Build squads and drops seasonal flavour tokens', () => {
    const info = formatPlaylist('Playlist_Habanero_NoBuild_PunchBerry_Squads');
    expect(info).toMatchObject({ mode: 'Zero Build', teamSize: 'Squads', label: 'Zero Build · Squads' });
    expect(info.raw).toBe('Playlist_Habanero_NoBuild_PunchBerry_Squads');
  });

  it('handles classic default playlists', () => {
    expect(formatPlaylist('Playlist_DefaultDuo').label).toBe('Battle Royale · Duos');
    expect(formatPlaylist('Playlist_DefaultSquad').label).toBe('Battle Royale · Squads');
  });

  it('handles arena and solo playlists', () => {
    expect(formatPlaylist('Playlist_ShowdownAlt_Duos').label).toBe('Arena · Duos');
    expect(formatPlaylist('Playlist_NoBuildBR_Solo').label).toBe('Zero Build · Solo');
    expect(formatPlaylist('Playlist_Tournament_Trios').label).toBe('Tournament · Trios');
  });

  it('falls back to title-cased tokens for unknown families', () => {
    expect(formatPlaylist('Playlist_Blitz_Solo').label).toBe('Blitz · Solo');
    expect(formatPlaylist('Playlist_WildWest_Duos').label).toBe('Wild West · Duos');
  });

  it('handles missing playlist names', () => {
    expect(formatPlaylist(null)).toMatchObject({ raw: null, label: 'Unknown mode', mode: 'Unknown mode' });
    expect(formatPlaylist('')).toMatchObject({ raw: null, label: 'Unknown mode' });
  });
});

describe('parseRelease', () => {
  it('pulls the release from the branch string', () => {
    expect(parseRelease('++Fortnite+Release-32.00')).toBe('32.00');
    expect(parseRelease('++Fortnite+Release-11.11-CL-123')).toBe('11.11');
    expect(parseRelease('unknown')).toBeNull();
    expect(parseRelease(null)).toBeNull();
  });
});

describe('buildMatch', () => {
  it('splits the lobby into real players and bots', () => {
    const match = buildMatch(makeRawPayload(), meta);

    expect(match.lobby).toMatchObject({
      tracked: 5,
      realPlayers: 3,
      bots: 2,
      botShare: 0.4,
      declaredMaxPlayers: 40,
    });
    expect(match.lobby.bots + match.lobby.realPlayers).toBe(match.lobby.tracked);
  });

  it('derives the headline result from the replay owner and stats event', () => {
    const match = buildMatch(makeRawPayload(), meta);

    expect(match.owner).toMatchObject({ name: 'Recorder', placement: 1, teamIndex: 3, kills: 5 });
    expect(match.result).toEqual({ placement: 1, eliminations: 5, victory: true });
    expect(match.playlist.label).toBe('Zero Build · Squads');
    expect(match.build.release).toBe('32.00');
    expect(match.playedAt).toBe('2026-01-15T20:30:00.000');
    expect(match.sourceFile).toBe('match.replay');
  });

  it('falls back to the recorder id when the owner flag is missing', () => {
    expect(buildMatch(makeRawPayload(), meta).owner?.name).toBe('Recorder');
  });

  it('handles lobbies with no bots', () => {
    const payload = makeRawPayload({
      players: [
        makePlayer({ index: 1, name: 'Solo', isReplayOwner: true, kills: 0, placement: 12 }),
        makePlayer({ index: 2, name: 'Other' }),
      ],
    });
    const match = buildMatch(payload, meta);
    expect(match.lobby).toMatchObject({ tracked: 2, realPlayers: 2, bots: 0, botShare: 0 });
  });

  it('handles a match with no players or stats without throwing', () => {
    const payload = makeRawPayload({ players: [], teams: [], stats: null });
    const match = buildMatch(payload, meta);
    expect(match.lobby).toMatchObject({ tracked: 0, realPlayers: 0, bots: 0, botShare: 0 });
    expect(match.owner).toBeNull();
    expect(match.result).toEqual({ placement: null, eliminations: null, victory: false });
  });

  it('uses the team placement when the owner has none', () => {
    const payload = makeRawPayload({
      players: [
        makePlayer({ index: 10, name: 'Owner', isReplayOwner: true, teamIndex: 3, placement: null, kills: 1 }),
      ],
      teams: [{ teamIndex: 3, placement: 4, teamKills: 1, partyOwnerId: 10, playerIds: [10], playerNames: ['Owner'] }],
      stats: null,
    });
    const match = buildMatch(payload, meta);
    expect(match.owner?.placement).toBe(4);
    expect(match.result).toMatchObject({ placement: 4, eliminations: 1, victory: false });
  });

  it('dedupes by game session first, then guid, then file hash', () => {
    const bySession = buildMatch(makeRawPayload(), meta);
    const sameAgain = buildMatch(makeRawPayload({ replay: { ...makeRawPayload().replay, guid: 'OTHER' } }), meta);
    expect(sameAgain.id).toBe(bySession.id);
    expect(bySession.fingerprint).toBe('session:session-1');

    const byGuid = buildMatch(makeRawPayload({ replay: { ...makeRawPayload().replay, gameSessionId: null } }), meta);
    expect(byGuid.fingerprint).toBe('guid:GUID-1');

    const byHash = buildMatch(
      makeRawPayload({ replay: { ...makeRawPayload().replay, gameSessionId: null, guid: null } }),
      { ...meta, fileHash: 'deadbeef' },
    );
    expect(byHash.fingerprint).toBe('sha256:deadbeef');
  });

  it('sorts real players with the owner first, then by placement; bots by eliminations', () => {
    const match = buildMatch(makeRawPayload(), meta);
    expect(match.players.map((p) => p.name)).toEqual(['Recorder', 'Teammate', 'Rival', 'Bot Alpha', 'Bot Beta']);
    expect(match.players[0].isReplayOwner).toBe(true);
  });

  it('gives every player a stable key and a readable fallback name', () => {
    const payload = makeRawPayload({
      players: [
        makePlayer({ index: null, playerId: null, epicId: null, name: null, isReplayOwner: false }),
        makePlayer({ index: 99, name: null, isBot: true, botId: 'bot-x', platform: null, kills: null, teamIndex: null }),
      ],
    });
    const match = buildMatch(payload, meta);
    expect(match.players[0]).toMatchObject({ name: 'Unknown player', id: 'player:0' });
    expect(match.players[1]).toMatchObject({ name: 'Unnamed bot', id: 'idx:99', isBot: true });
    expect(match.players[1].kills).toBeNull();
  });

  it('counts real players and bots per team', () => {
    const match = buildMatch(makeRawPayload(), meta);
    expect(match.teams[0]).toMatchObject({ teamIndex: 3, realPlayers: 2, bots: 0 });
    expect(match.teams[1]).toMatchObject({ teamIndex: 4, realPlayers: 0, bots: 1 });
  });

  it('toSummary strips the roster while keeping the lobby breakdown', () => {
    const match = buildMatch(makeRawPayload(), meta);
    const summary = toSummary(match);
    expect(summary).not.toHaveProperty('players');
    expect(summary).not.toHaveProperty('teams');
    expect(summary.lobby.bots).toBe(2);
  });
});

describe('sortSummaries', () => {
  it('puts the most recently played match first and tolerates missing dates', () => {
    const older = toSummary(buildMatch(makeRawPayload(), meta));
    older.id = 'older';
    older.playedAt = '2025-01-01T10:00:00.000';
    const newer = { ...older, id: 'newer', playedAt: '2026-06-01T10:00:00.000' };
    const unknown = { ...older, id: 'unknown', playedAt: null, importedAt: '2024-01-01T00:00:00.000Z' };

    expect(sortSummaries([older, unknown, newer]).map((m) => m.id)).toEqual(['newer', 'older', 'unknown']);
  });
});
