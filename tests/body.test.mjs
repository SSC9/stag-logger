// Unit tests for the body check-in logic. Synthetic numbers only; nothing here is a real measurement.
// Run with:  node tests/body.test.mjs      (or import { run } in a browser and call run())
import * as L from '../js/logic.js';
import { toCsv, parseCsv } from '../js/csv.js';

export function run() {
  const results = []; const t = (name, fn) => { try { fn(); results.push([name, true]); } catch (e) { results.push([name, false, String(e && e.message || e)]); } };
  const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m || 'not equal'}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`); };
  const GAP = 1.0;

  t('trial gap: fires at exactly 1.0 and above, not below', () => {
    eq(L.needsThird(30.0, 31.0, GAP), true, '1.0 apart');
    eq(L.needsThird(31.0, 30.0, GAP), true, 'order does not matter');
    eq(L.needsThird(30.0, 30.9, GAP), false, '0.9 apart');
    eq(L.needsThird(20.1, 19.1, GAP), true, 'float noise (1.0000000000000007) still counts as 1.0');
    eq(L.needsThird(30.0, 33.5, GAP), true, 'large gap');
    eq(L.needsThird(30.0, '', GAP), false, 'one reading missing: no prompt');
    eq(L.needsThird('30.0', '31.2', GAP), true, 'strings from inputs');
  });
  t('derived value: one reading, mean of two, median of three', () => {
    eq(L.derivedValue([30.0]), 30.0); eq(L.derivedValue([30.0, 31.0]), 30.5); eq(L.derivedValue([30.0, 32.0, 31.0]), 31.0);
    eq(L.derivedValue([30.0, 31.0, 40.0]), 31.0, 'median ignores the outlier');
    eq(L.derivedValue([]), null); eq(L.derivedValue(['', undefined]), null, 'missing is not zero');
  });

  const proto = { protocol_id: 'tape_simple_v1', landmark_version: 'simple_v1' };
  const mk = (id, date, rows, extra = {}) => ({ checkin_id: id, date, ...proto, logged_utc: date + 'T08:00:00Z', timezone: 'UTC', status: 'completed', photos: false,
    readings: rows.map(([site, side, trial, v, skip], i) => ({ measurement_id: `${id}_${i}`, site_id: site, side, trial, entered: v ?? '', value_cm: v ?? '', skipped_reason: skip || '', anchor_id: extra.anchor || '' })), ...extra });

  t('L and R are separate rows and separate values', () => {
    const c = mk('c1', '2030-01-10', [['arm_relaxed', 'L', 1, 30], ['arm_relaxed', 'L', 2, 30.4], ['arm_relaxed', 'R', 1, 32], ['arm_relaxed', 'R', 2, 32.2]]);
    const rows = L.measurementRows(c); eq(rows.length, 4);
    eq(rows.map(r => r.side + r.trial), ['L1', 'L2', 'R1', 'R2']);
    const v = L.checkinValues(c); eq(v['arm_relaxed:L'].derived, 30.2); eq(v['arm_relaxed:R'].derived, 32.1);
  });
  t('skipped site: blank value with a reason, never 0', () => {
    const c = mk('c2', '2030-01-11', [['chest', 'none', 1, null, 'no_tape']]);
    const r = L.measurementRows(c)[0]; eq(r.value_cm, ''); eq(r.value_as_entered, ''); eq(r.skipped_reason, 'no_tape'); eq(L.checkinValues(c)['chest:none'].derived, null);
  });
  t('a third reading is stored as trial 3 and the median is used', () => {
    const c = mk('c3', '2030-01-12', [['hips', 'none', 1, 90], ['hips', 'none', 2, 92], ['hips', 'none', 3, 90.4]]);
    eq(L.measurementRows(c).map(r => r.trial), [1, 2, 3]); eq(L.checkinValues(c)['hips:none'].derived, 90.4);
  });
  t('measurement rows carry protocol, landmark version and cm units', () => {
    const r = L.measurementRows(mk('c4', '2030-01-13', [['waist_navel', 'none', 1, 80]]))[0];
    eq([r.protocol_id, r.landmark_version, r.unit_entered, r.side], ['tape_simple_v1', 'simple_v1', 'cm', 'none']);
  });

  t('change since last: any interval, same protocol and landmark version only', () => {
    const a = mk('a', '2030-01-01', [['chest', 'none', 1, 100], ['chest', 'none', 2, 100]]);
    const legacyLike = { ...mk('x', '2030-01-15', [['chest', 'none', 1, 50], ['chest', 'none', 2, 50]]), landmark_version: 'other_v9' };
    const b = mk('b', '2030-01-20', [['chest', 'none', 1, 101.2], ['chest', 'none', 2, 101.2]]);
    const S = { tape: [a, legacyLike, b] };
    const ch = L.changeSince(S, b, 'chest:none', 1.0); eq(ch.prev, 100); eq(ch.delta, 1.2); eq(ch.flagged, true);
    eq(L.changeSince(S, a, 'chest:none', 1.0), null, 'first check-in has no previous');
    const small = mk('s', '2030-02-01', [['chest', 'none', 1, 101.7], ['chest', 'none', 2, 101.7]]);
    eq(L.changeSince({ tape: [a, b, small] }, small, 'chest:none', 1.0).flagged, false, '0.5 cm is under the flag');
    eq(L.lastDerived({ tape: [a, legacyLike, b] }, 'tape_simple_v1', 'simple_v1', 'chest:none'), 101.2, 'ghost text skips other landmark versions');
  });

  t('anchors: a redo supersedes and never overwrites', () => {
    const log = [{ t: '2030-01-01T00:00:00Z', type: 'body_anchor', data: { anchor_id: 'an1', site_id: 'arm_relaxed', side: 'L', reference: 'shoulder_tip_below', distance_cm: 14, landmark_version: 'simple_v1' } },
      { t: '2030-01-01T00:01:00Z', type: 'body_anchor', data: { anchor_id: 'an2', site_id: 'arm_relaxed', side: 'R', reference: 'shoulder_tip_below', distance_cm: 14.5, landmark_version: 'simple_v1' } },
      { t: '2030-02-01T00:00:00Z', type: 'body_anchor', data: { anchor_id: 'an3', site_id: 'arm_relaxed', side: 'L', reference: 'shoulder_tip_below', distance_cm: 15, landmark_version: 'simple_v1' } }];
    const S = L.fold(log, { exercises: {}, variants: {} });
    eq(S.anchors.length, 3, 'old rows kept'); eq(S.anchors[0].superseded_by, 'an3'); eq(S.anchors[0].distance_cm, 14, 'old value untouched');
    eq(S.anchors[1].superseded_by, ''); eq(S.anchors[2].superseded_by, '');
    eq(L.activeAnchor(S, 'arm_relaxed', 'L').anchor_id, 'an3'); eq(L.activeAnchor(S, 'arm_relaxed', 'R').anchor_id, 'an2'); eq(L.activeAnchor(S, 'thigh_mid', 'L'), null);
  });

  t('fold: tape check-ins and legacy check-ins stay apart; legacy values unchanged', () => {
    const legacy = { checkin_id: 'old', date: '2029-12-01', timezone: 'UTC', unit: 'in', values: { chest: '40', 'arm_relaxed:left': '12' }, photos: false };
    const tape = mk('new', '2030-01-01', [['chest', 'none', 1, 100]]);
    const S = L.fold([{ t: '2029-12-01T00:00:00Z', type: 'body_checkin', data: legacy }, { t: '2030-01-01T08:00:00Z', type: 'body_checkin', data: tape }], { exercises: {}, variants: {} });
    eq(S.checkins.length, 1); eq(S.tape.length, 1);
    const rows = L.checkinRows(S.checkins[0]); eq(rows.map(r => [r.site, r.side, r.value, r.unit, r.value_cm]), [['chest', '', 40, 'in', 101.6], ['arm_relaxed', 'left', 12, 'in', 30.5]]);
    const all = L.allCheckins(S); eq(all.map(c => [c.checkin_id, c.legacy, c.protocol_id]), [['new', false, 'tape_simple_v1'], ['old', true, 'legacy_v0']]);
  });
  t('deletion tombstone is recorded without the check-in data', () => {
    const S = L.fold([{ t: '2030-03-01T00:00:00Z', type: 'body_checkin_deleted', data: { deleted_checkin_id: 'gone' } }], { exercises: {}, variants: {} });
    eq(S.deletedCheckins.map(d => d.checkin_id), ['gone']);
  });
  t('CSV: columns and round trip', () => {
    const c = mk('c9', '2030-01-30', [['calf_max', 'L', 1, 38.1], ['calf_max', 'L', 2, 38.3]], { note: 'a, "quoted" note' });
    const text = toCsv(L.MEASUREMENT_COLS, L.measurementRows(c)), back = parseCsv(text);
    eq(Object.keys(back[0]), L.MEASUREMENT_COLS); eq(back.length, 2); eq(back[1].value_cm, '38.3');
    eq(parseCsv(toCsv(L.HEADER_COLS, [L.headerRow(c)]))[0].note, 'a, "quoted" note');
  });
  return results;
}

if (typeof process !== 'undefined' && process.argv && import.meta.url.endsWith(process.argv[1] || '#')) {
  const r = run(); for (const [n, ok, m] of r) console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${m ? '\n      ' + m : ''}`);
  process.exit(r.every(x => x[1]) ? 0 : 1);
}
