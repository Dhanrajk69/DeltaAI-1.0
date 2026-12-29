import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  acquirePaperOptionsLock,
  executeCoordinatedAllLegExit,
  reconcileOrphanedPaperOptionLocks,
} from '../src/server/optionsStrategyCoordinator.ts';
import {
  loadEngineState,
  releaseOptionsLockAtomic,
  tryAcquireOptionsLockAtomic,
  updateOptionsLockState,
  isOptionsLockActive,
} from '../src/server/engineStateStore.ts';

function makeTmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'deltaai-orphan-test-'));
}

test('reconcileOrphanedPaperOptionLocks purges PAPER lock with missing/invalid legs and leaves LIVE strictly untouched', () => {
  const dir = makeTmpDir();
  try {
    // 1. Seed a LIVE lock (must NEVER be touched!)
    const liveAcq = tryAcquireOptionsLockAtomic(dir, {
      activeStrategyName: 'Iron Condor',
      strategyGroupId: 'optgrp-ETH-311226-iron-condor-live1',
      mode: 'LIVE',
      underlying: 'ETH',
      expiry: '311226',
      legs: [], // even empty legs in LIVE must NOT be purged by PAPER reconciliation
    });
    assert.equal(liveAcq.acquired, true);
    updateOptionsLockState(dir, { lifecycleState: 'POSITION_ACTIVE' }, Date.now(), {
      mode: 'LIVE',
      underlying: 'ETH',
      strategyGroupId: 'optgrp-ETH-311226-iron-condor-live1',
    });

    // 2. Seed an orphaned PAPER lock with missing legs
    const paperOrphanAcq = tryAcquireOptionsLockAtomic(dir, {
      activeStrategyName: 'Iron Condor',
      strategyGroupId: 'optgrp-BTC-311226-iron-condor-orphan1',
      mode: 'PAPER',
      underlying: 'BTC',
      expiry: '311226',
      legs: [],
    });
    assert.equal(paperOrphanAcq.acquired, true);
    updateOptionsLockState(dir, { lifecycleState: 'POSITION_ACTIVE' }, Date.now(), {
      mode: 'PAPER',
      underlying: 'BTC',
      strategyGroupId: 'optgrp-BTC-311226-iron-condor-orphan1',
    });

    const auditEvents: any[] = [];
    const res = reconcileOrphanedPaperOptionLocks(dir, {
      paperAuditLogs: [],
      appendAuditLog: (e) => auditEvents.push(e),
    });

    assert.equal(res.checkedCount, 1);
    assert.equal(res.purgedGroups.length, 1);
    assert.equal(res.purgedGroups[0].strategyGroupId, 'optgrp-BTC-311226-iron-condor-orphan1');
    assert.equal(res.purgedGroups[0].reason, 'MISSING_OR_INVALID_LEGS');
    assert.equal(auditEvents.length, 1);
    assert.equal(auditEvents[0].engine, 'OPTIONS');
    assert.equal(auditEvents[0].mode, 'PAPER');
    assert.equal(auditEvents[0].strategyGroupId, 'optgrp-BTC-311226-iron-condor-orphan1');

    const postState = loadEngineState(dir);
    assert.equal(isOptionsLockActive(postState.optionsLocksByKey?.['PAPER:BTC'], 'PAPER'), false);
    // LIVE lock must remain completely intact!
    assert.equal(isOptionsLockActive(postState.optionsLocksByKey?.['LIVE:ETH'], 'LIVE'), true);
    assert.equal(postState.optionsStrategyLock.mode, 'LIVE');
    assert.equal(postState.optionsStrategyLock.strategyGroupId, 'optgrp-ETH-311226-iron-condor-live1');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('reconcileOrphanedPaperOptionLocks flags valid-legs PAPER lock when no EXECUTED [PAPER] audit record matches groupId', () => {
  const dir = makeTmpDir();
  try {
    const groupId = 'optgrp-BTC-311226-iron-condor-noaudit';
    const acq = acquirePaperOptionsLock({
      dataDir: dir,
      strategyName: 'Iron Condor',
      strategyGroupId: groupId,
      underlying: 'BTC',
      expiry: '311226',
      legs: [
        { symbol: 'P-BTC-88000-311226', isShort: false, contracts: 1, entryPrice: 120, contractValue: 0.001, optionType: 'PUT', strike: 88000 },
        { symbol: 'P-BTC-89000-311226', isShort: true, contracts: 1, entryPrice: 250, contractValue: 0.001, optionType: 'PUT', strike: 89000 },
        { symbol: 'C-BTC-91000-311226', isShort: true, contracts: 1, entryPrice: 250, contractValue: 0.001, optionType: 'CALL', strike: 91000 },
        { symbol: 'C-BTC-92000-311226', isShort: false, contracts: 1, entryPrice: 120, contractValue: 0.001, optionType: 'CALL', strike: 92000 },
      ],
    });
    assert.equal(acq.acquired, true);

    // Without matching audit record -> flagged
    const flaggedLogs: any[] = [];
    const flagRes = reconcileOrphanedPaperOptionLocks(dir, {
      paperAuditLogs: [],
      appendAuditLog: (e) => flaggedLogs.push(e),
    });
    assert.equal(flagRes.purgedGroups.length, 0);
    assert.equal(flagRes.flaggedGroups.length, 1);
    assert.equal(flagRes.flaggedGroups[0].strategyGroupId, groupId);
    assert.equal(flaggedLogs[0].strategyGroupId, groupId);

    // With matching EXECUTED [PAPER] audit record -> clean (0 flagged, 0 purged)
    const cleanRes = reconcileOrphanedPaperOptionLocks(dir, {
      paperAuditLogs: [
        {
          id: `opt-log-paper-exec-${groupId}`,
          engine: 'OPTIONS',
          category: 'OPTIONS_LAB',
          type: 'EXECUTION',
          mode: 'PAPER',
          title: `EXECUTED [PAPER] · Iron Condor (4 Legs · BTC)`,
          strategyGroupId: groupId,
          groupId,
          message: `Iron Condor executed [PAPER] (group=${groupId})`,
        },
      ],
    });
    assert.equal(cleanRes.purgedGroups.length, 0);
    assert.equal(cleanRes.flaggedGroups.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('PAPER close-basket and reset release PAPER locks cleanly without affecting LIVE locks', async () => {
  const dir = makeTmpDir();
  try {
    // Seed both LIVE ETH and PAPER BTC locks
    tryAcquireOptionsLockAtomic(dir, {
      activeStrategyName: 'Iron Condor',
      strategyGroupId: 'optgrp-ETH-311226-live',
      mode: 'LIVE',
      underlying: 'ETH',
      expiry: '311226',
      legs: [{ legId: 'l1', symbol: 'C-ETH-3500-311226', side: 'sell', orderedQty: 1, filledQty: 1, entryPrice: 50, contractValue: 0.01, status: 'FILLED' }],
    });
    const paperGroupId = 'optgrp-BTC-311226-paper-close';
    acquirePaperOptionsLock({
      dataDir: dir,
      strategyName: 'Iron Condor',
      strategyGroupId: paperGroupId,
      underlying: 'BTC',
      expiry: '311226',
      legs: [
        { symbol: 'P-BTC-88000-311226', isShort: false, contracts: 1, entryPrice: 120, contractValue: 0.001, optionType: 'PUT', strike: 88000 },
        { symbol: 'C-BTC-92000-311226', isShort: false, contracts: 1, entryPrice: 120, contractValue: 0.001, optionType: 'CALL', strike: 92000 },
      ],
    });

    // Coordinated close on PAPER releases PAPER lock and leaves LIVE lock untouched
    const exitRes = await executeCoordinatedAllLegExit({
      deps: {
        dataDir: dir,
        apiKey: '',
        apiSecret: '',
        environment: 'PAPER',
        fetchSignedGet: async () => ({ ok: true, json: { result: [] } }),
        dispatchOrder: async () => ({ ok: true }),
      },
      mode: 'PAPER',
      strategyName: 'Iron Condor',
      strategyGroupId: paperGroupId,
      underlying: 'BTCUSD',
      reason: 'Manual Close Entire Strategy',
      fallbackLegs: [
        { symbol: 'P-BTC-88000-311226', isShort: false, contracts: 1, entryPrice: 120, exitRefPrice: 125, contractValue: 0.001 },
        { symbol: 'C-BTC-92000-311226', isShort: false, contracts: 1, entryPrice: 120, exitRefPrice: 118, contractValue: 0.001 },
      ],
    });
    assert.equal(exitRes.ok, true);
    assert.equal(exitRes.lockStatus, 'RELEASED');

    let st = loadEngineState(dir);
    assert.equal(isOptionsLockActive(st.optionsLocksByKey?.['PAPER:BTC'], 'PAPER'), false);
    assert.equal(isOptionsLockActive(st.optionsLocksByKey?.['LIVE:ETH'], 'LIVE'), true);

    // Seed another PAPER lock and simulate PAPER reset
    acquirePaperOptionsLock({
      dataDir: dir,
      strategyName: 'Iron Condor',
      strategyGroupId: 'optgrp-BTC-311226-paper-reset',
      underlying: 'BTC',
      expiry: '311226',
      legs: [{ symbol: 'P-BTC-88000-311226', isShort: false, contracts: 1, entryPrice: 120, contractValue: 0.001, optionType: 'PUT', strike: 88000 }],
    });
    releaseOptionsLockAtomic(dir, 'CLOSED', Date.now(), { mode: 'PAPER' });
    st = loadEngineState(dir);
    assert.equal(isOptionsLockActive(st.optionsLocksByKey?.['PAPER:BTC'], 'PAPER'), false);
    assert.equal(isOptionsLockActive(st.optionsLocksByKey?.['LIVE:ETH'], 'LIVE'), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('server.ts, serverAutoEngine.ts, and useOptionsStrategyEngine.ts wire persistent EXECUTED [PAPER] audit, groupId, and reset cleanup', () => {
  const serverSrc = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf8');
  const autoSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/server/serverAutoEngine.ts'), 'utf8');
  const hookSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/hooks/useOptionsStrategyEngine.ts'), 'utf8');

  assert.ok(serverSrc.includes('reconcileOrphanedPaperOptionLocks('));
  assert.ok(serverSrc.includes('opt-log-paper-exec-${paperGroup.strategyGroupId}'));
  assert.ok(serverSrc.includes('opt-log-paper-exit-${closedGroupId'));
  assert.ok(autoSrc.includes('opt-log-paper-exec-${paperOptRes.strategyGroupId}'));
  assert.ok(autoSrc.includes("engine: 'OPTIONS'"));
  assert.ok(hookSrc.includes("l?.category === 'OPTIONS_LAB'"));
  assert.ok(hookSrc.includes("writeModeJson(MODE_STORAGE_KEYS.optionsLegs('PAPER'), null)"));
  assert.ok(hookSrc.includes('setOptionsLocksByKey((prev) =>'));
});
