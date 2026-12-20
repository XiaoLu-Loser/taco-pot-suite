/**
 * 模块职责：计算塔可小锅饭当前 16:00 BJT 统计周期内的整池与分账号主力模型成功/发起计数、异常码分布及各饭票日志数。
 * 核心导出：computeTacoCycleStats
 */

import {
  Account,
  AccountTier,
  CycleModelCount,
  InvocationRecord,
  TacoCycleStats,
} from '../shared/types';
import { canonicalUpstreamModel } from '../gateway/catalog';
import { QuotaDay } from '../gateway/stores';

const TRACKED_CYCLE_MODELS = [
  'gemini-4-carbon',
  'gemini-4-neon',
  'gemini-helium',
  'gemini-4-hydrogen',
] as const;

function createEmptyTrackedModels(): Record<string, CycleModelCount> {
  return {
    'gemini-4-carbon': { success: 0, total: 0 },
    'gemini-4-neon': { success: 0, total: 0 },
    'gemini-helium': { success: 0, total: 0 },
    'gemini-4-hydrogen': { success: 0, total: 0 },
  };
}

export function computeTacoCycleStats(
  accounts: Account[],
  allInvocations: InvocationRecord[],
  shareInFlight: number,
): {
  tacoStats: TacoCycleStats;
  logCountByKey: Record<string, number>;
} {
  const cycle = QuotaDay.cycleRangeBjt();
  const poolModels = createEmptyTrackedModels();
  const poolErrors: Record<string, number> = {};
  const accMap = new Map<
    string,
    {
      accountId: string;
      accountLabel: string;
      tier: AccountTier;
      enabled: boolean;
      signedIn: boolean;
      models: Record<string, CycleModelCount>;
      errors: Record<string, number>;
    }
  >();

  for (const a of accounts) {
    accMap.set(a.id, {
      accountId: a.id,
      accountLabel: a.label,
      tier: a.tier,
      enabled: a.enabled,
      signedIn: a.signedIn,
      models: createEmptyTrackedModels(),
      errors: {},
    });
  }

  let activeInFlight = 0;
  const logCountByKey: Record<string, number> = {};

  for (const rec of allInvocations) {
    if (rec.callerKeyId) {
      logCountByKey[rec.callerKeyId] = (logCountByKey[rec.callerKeyId] ?? 0) + 1;
    }
    if (rec.status === 'ACTIVE') activeInFlight++;
    if (rec.startedAt < cycle.startAt) continue;

    const canonical = canonicalUpstreamModel(rec.upstreamModel || rec.model || '');
    const isOk = rec.status === 'SUCCESS';
    const isErr = rec.status === 'ERROR' || rec.status === 'CANCELLED' || rec.httpStatus >= 400;
    const errKey = String(rec.httpStatus || (rec.status === 'CANCELLED' ? 499 : 500));
    const isTracked = (TRACKED_CYCLE_MODELS as readonly string[]).includes(canonical);

    if (isTracked) {
      poolModels[canonical].total += 1;
      if (isOk) poolModels[canonical].success += 1;
    }
    if (isErr && rec.status !== 'ACTIVE') {
      poolErrors[errKey] = (poolErrors[errKey] ?? 0) + 1;
    }

    const accEntry =
      (rec.accountId ? accMap.get(rec.accountId) : undefined) ||
      (rec.accountLabel ? [...accMap.values()].find((x) => x.accountLabel === rec.accountLabel) : undefined);
    if (accEntry) {
      if (isTracked) {
        accEntry.models[canonical].total += 1;
        if (isOk) accEntry.models[canonical].success += 1;
      }
      if (isErr && rec.status !== 'ACTIVE') {
        accEntry.errors[errKey] = (accEntry.errors[errKey] ?? 0) + 1;
      }
    }
  }

  return {
    tacoStats: {
      cycleStartAt: cycle.startAt,
      cycleEndAt: cycle.endAt,
      cycleRangeBjt: cycle.text,
      activeInFlight: Math.max(activeInFlight, shareInFlight),
      poolModels,
      poolErrors,
      byAccount: [...accMap.values()],
    },
    logCountByKey,
  };
}
