import test from 'node:test';
import assert from 'node:assert/strict';
import { DELTA_NAV_ITEMS, resolveActiveNavId } from '../src/config/navigation';
import { inferPrimaryBlockerCode } from '../src/server/serverAutoEngine';

test('DELTA_NAV_ITEMS merges performance-dashboard into performance Analytics & PnL', () => {
  const navIds = DELTA_NAV_ITEMS.map((item) => item.id);
  assert.equal(navIds.includes('performance'), true);
  assert.equal((navIds as string[]).includes('performance-dashboard'), false);
  assert.equal(resolveActiveNavId({ currentTab: 'performance-dashboard' }), 'performance');
  assert.equal(resolveActiveNavId({ currentTab: 'performance' }), 'performance');
  assert.equal(resolveActiveNavId({ currentTab: 'dashboard' }), 'dashboard');
});

test('inferPrimaryBlockerCode categorizes server execution and risk blockers accurately', () => {
  assert.equal(inferPrimaryBlockerCode('READY', 'READY', 'All gates passed'), 'READY');
  assert.equal(inferPrimaryBlockerCode('STANDBY', 'STANDBY', 'Disarmed'), 'PAIR_DISARMED');
  assert.equal(inferPrimaryBlockerCode('MANAGING', 'MANAGING', 'Open position'), 'OPEN_POSITION_MANAGING');
  assert.equal(
    inferPrimaryBlockerCode('SKIPPED', 'SKIPPED — KILL SWITCH', 'Manual hard lock active'),
    'KILL_SWITCH_ACTIVE'
  );
  assert.equal(
    inferPrimaryBlockerCode('SKIPPED', 'SKIPPED — WAIT 5M CROSS', 'Waiting closed candle'),
    'WAIT_5M_GATE'
  );
  assert.equal(
    inferPrimaryBlockerCode('SKIPPED', 'SKIPPED — CPR', '5M CPR width 0.34% exceeds threshold'),
    'CPR_WIDTH_BLOCK'
  );
  assert.equal(
    inferPrimaryBlockerCode('SKIPPED', 'SKIPPED — MARGIN CAP', 'Exceeds max 35% margin cap'),
    'MARGIN_OR_SIZE_CAP'
  );
  assert.equal(
    inferPrimaryBlockerCode('SKIPPED', 'SKIPPED — PAPER', 'Server engine in PAPER mode'),
    'PAPER_MODE_ACTIVE'
  );
});
