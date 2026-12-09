import { readFileSync } from 'fs';
import { join } from 'path';
import { activeDuringNoticeSql, PURGE_CRITERIA } from '../database/purge';
import { OPEN_PURGE_ITEM_SQL, purgeNoticeView } from './users.service';

/**
 * BE-14 (inscription-essai 0.5.0, PurgeNoticeView et x-purge-notice-source) : vue du preavis rendue par GET /v1/me, ou null.
 */
const RUN = '3f6c2a8e-1d4b-4c7a-9e2f-5b8d0a1c3e47';
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('purgeNoticeView', () => {
  const now = new Date('2026-12-09T22:30:00Z'); // 23:30 a Douala (UTC+1) : encore le 9

  it('aucun item ouvert : null', () => {
    expect(purgeNoticeView(undefined, 'Africa/Douala', now)).toBeNull();
  });

  it('compte actif pendant le preavis (essai, paiement, export, numero prouve) : null', () => {
    expect(purgeNoticeView({ run_id: RUN, notice_sent_at: new Date('2026-12-01T08:00:00Z'), active: true }, 'Africa/Douala', now)).toBeNull();
  });

  it('avis envoye : jour local de notice_sent_at + notice.days_before', () => {
    const v = purgeNoticeView({ run_id: RUN, notice_sent_at: new Date('2026-12-01T23:30:00Z'), active: false }, 'Africa/Douala', now, 30);
    // 23:30 UTC = 00:30 le 2 decembre a Douala : le jour metier est le 2.
    expect(v).toEqual({ run_id: RUN, delete_not_before: '2027-01-01' });
  });

  it('avis pas encore envoye : maintenant + notice.days_before (criteres par defaut)', () => {
    expect(PURGE_CRITERIA.noticeDaysBefore).toBe(30);
    expect(purgeNoticeView({ run_id: RUN, notice_sent_at: null, active: false }, 'Africa/Douala', now)).toEqual({ run_id: RUN, delete_not_before: '2027-01-08' });
  });

  it('forme du contrat : run_id uuid v4 et date YYYY-MM-DD, aucune autre cle', () => {
    const v = purgeNoticeView({ run_id: RUN, notice_sent_at: null, active: false }, 'Africa/Douala', now)!;
    expect(Object.keys(v).sort()).toEqual(['delete_not_before', 'run_id']);
    expect(v.run_id).toMatch(UUID_V4);
    expect(v.delete_not_before).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('OPEN_PURGE_ITEM_SQL (x-purge-notice-source)', () => {
  const q = OPEN_PURGE_ITEM_SQL.replace(/\s+/g, ' ');
  it('statuts des passes et items ouverts, la passe la plus recente, une ligne', () => {
    expect(q).toContain(`WHERE i.user_id = $1 AND r.status IN ('preavis', 'attente', 'execution') AND i.status IN ('a_traiter', 'reporte')`);
    expect(q).toContain('JOIN account_purge_runs r ON r.id = i.run_id');
    expect(q).toContain('ORDER BY r.created_at DESC, r.id DESC LIMIT 1');
  });

  it('critere d activite : la fonction de DI-02 elle-meme (jamais une copie)', () => {
    expect(OPEN_PURGE_ITEM_SQL).toContain(activeDuringNoticeSql('u', 'i.notice_sent_at'));
    const svc = readFileSync(join(__dirname, 'users.service.ts'), 'utf8');
    expect(svc).not.toMatch(/FROM trial_grants g WHERE g\.user_id/);
  });
});
