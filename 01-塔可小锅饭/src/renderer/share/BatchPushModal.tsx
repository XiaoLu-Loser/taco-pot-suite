/**
 * 模块职责：批量生成饭票 Key、导出 TXT/CSV/JSON 及一键直推至直播开奖站（:3801）或盲盒抽奖站（:3103）弹窗。
 * 核心导出：BatchPushModal
 */

import React, { useEffect, useState } from 'react';
import { Copy, Download, Gift, RefreshCw, Sparkles, Upload } from 'lucide-react';
import {
  Account,
  DashboardSnapshot,
  ModelLimitRule,
  ShareKey,
  WorkBuddyModelInfo,
} from '../../shared/types';
import { getErrorMessage } from '../utils/formatters';
import {
  ALL_MODELS,
  computeExpiryAndReset,
  defaultBatchModelQuotas,
  downloadTextFile,
  ExpiryMode,
  LotteryPrizeItem,
  parseIntLimit,
} from './shareHelpers';

export interface BatchPushModalProps {
  open: boolean;
  onClose: () => void;
  accounts: Account[];
  wbModels: WorkBuddyModelInfo[];
  modelAliases?: Record<string, string>;
  activePublicUrl: string | null;
  baseUrl: string;
  cycleEndAt?: number;
  setSnapshot: (s: DashboardSnapshot) => void;
  copy: (text: string, label: string) => Promise<void>;
  showToast: (msg: string) => void;
}

export function BatchPushModal({
  open,
  onClose,
  accounts,
  wbModels,
  modelAliases,
  activePublicUrl,
  baseUrl,
  cycleEndAt,
  setSnapshot,
  copy,
  showToast,
}: BatchPushModalProps) {
  const [batchCount, setBatchCount] = useState('10');
  const [batchPrefix, setBatchPrefix] = useState('抽奖-4N');
  const [batchExpiryMode, setBatchExpiryMode] = useState<ExpiryMode>('7D');
  const [batchMaxConc, setBatchMaxConc] = useState('1');
  const [batchBoundAccountId, setBatchBoundAccountId] = useState('');
  const [batchAllowAll, setBatchAllowAll] = useState(false);
  const [batchSelectedModels, setBatchSelectedModels] = useState<Record<string, boolean>>({
    'gemini-4-neon': true,
  });
  const [batchModelQuotas, setBatchModelQuotas] = useState<Record<string, string>>(defaultBatchModelQuotas);
  const [batchCreating, setBatchCreating] = useState(false);
  const [batchGeneratedKeys, setBatchGeneratedKeys] = useState<ShareKey[]>([]);
  const [batchQuotaHint, setBatchQuotaHint] = useState('');
  const [batchModelTag, setBatchModelTag] = useState('pg-gemini-4-neon');

  const [lotteryAdminUrl, setLotteryAdminUrl] = useState(() => {
    try {
      return localStorage.getItem('taco_lottery_admin_url') || 'http://127.0.0.1:3103';
    } catch {
      return 'http://127.0.0.1:3103';
    }
  });
  const [lotteryAdminToken, setLotteryAdminToken] = useState(() => {
    try {
      return localStorage.getItem('taco_lottery_admin_token') || '';
    } catch {
      return '';
    }
  });
  const [lotteryPrizes, setLotteryPrizes] = useState<LotteryPrizeItem[]>([]);
  const [lotteryTargetPrizeId, setLotteryTargetPrizeId] = useState('');
  const [lotteryCreateNewPrize, setLotteryCreateNewPrize] = useState(false);
  const [lotteryNewPrizeName, setLotteryNewPrizeName] = useState('');
  const [lotteryNewPrizeRarity, setLotteryNewPrizeRarity] = useState('R');
  const [lotteryNewPrizeWeight, setLotteryNewPrizeWeight] = useState('20');
  const [lotteryBusy, setLotteryBusy] = useState(false);
  const [lotteryPushResult, setLotteryPushResult] = useState<string>('');

  const [pushTargetTab, setPushTargetTab] = useState<'LIVE' | 'BOX'>(() => {
    try {
      return localStorage.getItem('taco_push_target_tab') === 'BOX' ? 'BOX' : 'LIVE';
    } catch {
      return 'LIVE';
    }
  });
  const [liveLotteryUrl, setLiveLotteryUrl] = useState(() => {
    try {
      const saved = localStorage.getItem('taco_live_lottery_url') || '';
      if (!saved || saved === 'http://127.0.0.1:3201' || saved === 'http://localhost:3201') {
        return 'http://127.0.0.1:3801';
      }
      return saved;
    } catch {
      return 'http://127.0.0.1:3801';
    }
  });
  const [liveHostPassword, setLiveHostPassword] = useState(() => {
    try {
      return localStorage.getItem('taco_live_host_pwd') || '';
    } catch {
      return '';
    }
  });
  const [livePrizeName, setLivePrizeName] = useState('');
  const [livePrizeDesc, setLivePrizeDesc] = useState('');
  const [liveIncludeUrlInfo, setLiveIncludeUrlInfo] = useState(true);
  const [liveBusy, setLiveBusy] = useState(false);
  const [livePushResult, setLivePushResult] = useState('');

  useEffect(() => {
    if (open) {
      setLotteryPushResult('');
      setLivePushResult('');
    }
  }, [open]);

  if (!open) return null;

  const describeBatchSelection = () => {
    const chosen = batchAllowAll
      ? []
      : Object.entries(batchSelectedModels)
          .filter(([, on]) => on)
          .map(([m]) => m);
    const parts: string[] = [];
    for (const m of chosen) {
      const meta = ALL_MODELS.find((x) => x.upstream === m);
      const q = parseIntLimit(batchModelQuotas[m] || '');
      const label = meta ? meta.short : m;
      parts.push(q >= 0 ? `${label} ${q}次/日` : `${label} 不限`);
    }
    const expLabel =
      batchExpiryMode === 'ONE_CYCLE'
        ? '本周期有效'
        : batchExpiryMode === '1D'
          ? '24小时有效'
          : batchExpiryMode === '7D'
            ? '7天有效'
            : batchExpiryMode === '30D'
              ? '30天有效'
              : '长期(16:00刷新)';
    const hint = batchAllowAll
      ? `全模型可用 · ${expLabel}`
      : `${parts.join(' + ') || '自定义模型'} · ${expLabel}`;
    const toExposed = (m: string) => {
      const custom = modelAliases?.[m]?.trim();
      if (custom) return custom;
      return m.startsWith('gemini-') ? `pg-${m}` : m;
    };
    const tag = batchAllowAll
      ? 'all-models'
      : chosen.length === 1
        ? toExposed(chosen[0])
        : chosen.map(toExposed).join(',');
    return { chosen, hint, tag };
  };

  const handleBatchGenerate = async () => {
    if (!window.gatewayApi.batchCreateShareKeys) return;
    const countNum = Math.max(1, Math.min(200, Math.floor(Number(batchCount) || 0)));
    const prefix = batchPrefix.trim();
    if (!prefix) {
      showToast('请填写批量名称前缀（例如 抽奖-4N）');
      return;
    }
    const { chosen, hint, tag } = describeBatchSelection();
    if (!batchAllowAll && chosen.length === 0) {
      showToast('请至少勾选一个模型，或开启「开放全部模型」');
      return;
    }

    const modelLimits: Record<string, Partial<ModelLimitRule>> = {};
    if (!batchAllowAll) {
      for (const m of chosen) {
        const qty = parseIntLimit(batchModelQuotas[m] || '');
        if (qty >= 0) {
          modelLimits[m] = {
            dailyRequests: qty,
            totalRequests: batchExpiryMode === 'ONE_CYCLE' ? qty : -1,
            dailyTokens: -1,
            totalTokens: -1,
          };
        }
      }
    }

    const { cycleReset, expiresAt } = computeExpiryAndReset(batchExpiryMode, cycleEndAt);

    setBatchCreating(true);
    setLotteryPushResult('');
    try {
      const res = await window.gatewayApi.batchCreateShareKeys(countNum, prefix, {
        note: `抽奖分发批次 · ${hint}`,
        enabled: true,
        memberType: 'LOTTERY',
        cycleReset,
        expiresAt,
        maxConcurrency: parseIntLimit(batchMaxConc),
        boundAccountId: batchBoundAccountId || null,
        refundOnUpstreamError: false,
        allowSubShare: false,
        allowedModels: chosen,
        modelLimits,
      });
      setSnapshot(res.snapshot);
      setBatchGeneratedKeys(res.keys);
      setBatchQuotaHint(hint);
      setBatchModelTag(tag);
      if (!lotteryNewPrizeName) {
        setLotteryNewPrizeName(`${prefix}（${hint}）`);
      }
      setLivePrizeName(`${prefix}（${hint}）`);
      setLivePrizeDesc(hint);
      showToast(`已成功生成 ${res.keys.length} 张饭票 Key，可直接导出或一键推送！`);
    } catch (err) {
      showToast(`批量生成失败：${getErrorMessage(err)}`);
    } finally {
      setBatchCreating(false);
    }
  };

  const buildLotteryKeyPayload = (keysList: ShareKey[]) => {
    const base = (activePublicUrl || baseUrl).replace(/\/+$/, '');
    const apiBaseUrl = `${base}/v1`;
    return keysList.map((k) => ({
      key: k.key,
      label: k.name,
      quotaHint: batchQuotaHint || k.note || '',
      apiBaseUrl,
      quotaUrl: `${base}/q?k=${encodeURIComponent(k.key)}`,
    }));
  };

  const exportBatchFile = (fmt: 'txt' | 'csv' | 'json') => {
    if (batchGeneratedKeys.length === 0) return;
    const payload = buildLotteryKeyPayload(batchGeneratedKeys);
    const stamp = new Date().toISOString().slice(0, 10);
    const safePrefix = (batchPrefix.trim() || 'taco-keys').replace(/[^\w\u4e00-\u9fa5-]+/g, '_');
    if (fmt === 'txt') {
      downloadTextFile(`${safePrefix}-${stamp}.txt`, payload.map((x) => x.key).join('\n'));
    } else if (fmt === 'csv') {
      const header = 'key,label,quotaHint,apiBaseUrl,quotaUrl';
      const rows = payload.map(
        (x) =>
          `"${x.key}","${x.label.replace(/"/g, '""')}","${x.quotaHint.replace(/"/g, '""')}","${x.apiBaseUrl}","${x.quotaUrl}"`,
      );
      downloadTextFile(`${safePrefix}-${stamp}.csv`, [header, ...rows].join('\n'), 'text/csv;charset=utf-8');
    } else {
      downloadTextFile(`${safePrefix}-${stamp}.json`, JSON.stringify(payload, null, 2), 'application/json;charset=utf-8');
    }
    showToast(`已导出 ${payload.length} 把 Key (${fmt.toUpperCase()})`);
  };

  const saveLotteryConnPrefs = (url: string, token: string) => {
    try {
      localStorage.setItem('taco_lottery_admin_url', url);
      localStorage.setItem('taco_lottery_admin_token', token);
    } catch {
      // ignore storage failure
    }
  };

  const handleFetchLotteryPrizes = async () => {
    if (!window.gatewayApi.fetchLotteryPrizes) return;
    const url = lotteryAdminUrl.trim();
    const tok = lotteryAdminToken.trim();
    if (!url || !tok) {
      showToast('请先填写抽奖站后台地址与直推 API Token');
      return;
    }
    saveLotteryConnPrefs(url, tok);
    setLotteryBusy(true);
    setLotteryPushResult('');
    try {
      const res = await window.gatewayApi.fetchLotteryPrizes(url, tok);
      setLotteryPrizes(res.prizes);
      if (res.prizes.length > 0 && !lotteryTargetPrizeId) {
        setLotteryTargetPrizeId(res.prizes[0].id);
        setLotteryCreateNewPrize(false);
      } else if (res.prizes.length === 0) {
        setLotteryCreateNewPrize(true);
      }
      showToast(`已连通抽奖站！获取到 ${res.prizes.length} 个模型奖池`);
    } catch (err) {
      showToast(getErrorMessage(err) || '连接抽奖站失败');
    } finally {
      setLotteryBusy(false);
    }
  };

  const handlePushBatchToLottery = async () => {
    if (!window.gatewayApi.pushKeysToLottery) return;
    if (batchGeneratedKeys.length === 0) {
      showToast('请先在上方批量生成一批 Key');
      return;
    }
    const url = lotteryAdminUrl.trim();
    const tok = lotteryAdminToken.trim();
    if (!url || !tok) {
      showToast('请先填写抽奖站后台地址与直推 Token');
      return;
    }
    if (!lotteryCreateNewPrize && !lotteryTargetPrizeId) {
      showToast('请先拉取并选择目标奖池，或勾选「新建奖池并导入」');
      return;
    }
    saveLotteryConnPrefs(url, tok);
    setLotteryBusy(true);
    setLotteryPushResult('');
    try {
      const payload = buildLotteryKeyPayload(batchGeneratedKeys);
      const res = await window.gatewayApi.pushKeysToLottery({
        adminUrl: url,
        adminToken: tok,
        prizeId: lotteryCreateNewPrize ? '' : lotteryTargetPrizeId,
        createPrize: lotteryCreateNewPrize
          ? {
              name: lotteryNewPrizeName.trim() || `${batchPrefix.trim() || '模型盲盒'}`,
              modelTag: batchModelTag || 'custom-model',
              rarity: lotteryNewPrizeRarity,
              weight: Math.max(1, Number(lotteryNewPrizeWeight) || 20),
              description: batchQuotaHint,
            }
          : undefined,
        keys: payload,
      });
      if (Array.isArray(res.prizes)) {
        setLotteryPrizes(res.prizes);
        setLotteryTargetPrizeId(res.prizeId);
        setLotteryCreateNewPrize(false);
      }
      const msg = `✅ 已推送到「${res.prizeName}」：成功入库 ${res.imported} 把（重复 ${res.duplicates}），该奖池当前总可抽库存 ${res.availableKeys} 把`;
      setLotteryPushResult(msg);
      showToast(msg);
    } catch (err) {
      showToast(`推送失败：${getErrorMessage(err)}`);
    } finally {
      setLotteryBusy(false);
    }
  };

  const switchPushTargetTab = (tab: 'LIVE' | 'BOX') => {
    setPushTargetTab(tab);
    try {
      localStorage.setItem('taco_push_target_tab', tab);
    } catch {
      // ignore
    }
  };

  const handlePushBatchToLiveLottery = async () => {
    if (!window.gatewayApi.pushKeysToLiveLottery) return;
    if (batchGeneratedKeys.length === 0) {
      showToast('请先在上方批量生成一批 Key');
      return;
    }
    const url = liveLotteryUrl.trim();
    const pwd = liveHostPassword.trim();
    const pName = livePrizeName.trim() || `${batchPrefix.trim() || '直播大奖'}（${batchQuotaHint}）`;
    const pDesc = livePrizeDesc.trim() || batchQuotaHint;
    if (!url || !pwd) {
      showToast('请先填写直播开奖站地址与房主密码');
      return;
    }
    try {
      localStorage.setItem('taco_live_lottery_url', url);
      localStorage.setItem('taco_live_host_pwd', pwd);
    } catch {
      // ignore
    }
    setLiveBusy(true);
    setLivePushResult('');
    try {
      const base = (activePublicUrl || baseUrl).replace(/\/+$/, '');
      const rewards = batchGeneratedKeys.map((k) =>
        liveIncludeUrlInfo
          ? `Key: ${k.key} | 接口: ${base}/v1 | 查余量: ${base}/q?k=${encodeURIComponent(k.key)}`
          : k.key,
      );
      const res = await window.gatewayApi.pushKeysToLiveLottery({
        liveUrl: url,
        hostPassword: pwd,
        prizeName: pName,
        prizeDesc: pDesc,
        rewards,
      });
      const msg = `✅ 已推送到直播开奖站「${res.pack.prizeName}」（共 ${res.pack.rewards.length} 把 Key，待开奖队列共 ${res.pendingCount} 个包）— 前往直播站 /host 点「一键填入」即可同步开奖！`;
      setLivePushResult(msg);
      showToast(msg);
    } catch (err) {
      showToast(`推送失败：${getErrorMessage(err)}`);
    } finally {
      setLiveBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal"
        style={{ width: 680, maxWidth: '94vw', maxHeight: '88vh', overflowY: 'auto' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="row-actions" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
          <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
            <Gift size={17} style={{ color: 'var(--accent)' }} />
            批量生成饭票 Key · 导出 / 直推抽奖站
          </h3>
          <button className="btn btn-sm" onClick={onClose}>关闭</button>
        </div>

        <div className="taco-section-box" style={{ marginBottom: 12 }}>
          <div className="stat-label" style={{ marginBottom: 8 }}>第 1 步：批量生成本地饭票 Key（立即生效于塔可小锅饭）</div>
          <div className="grid-2" style={{ marginBottom: 10 }}>
            <div>
              <div className="stat-label" style={{ marginBottom: 4 }}>名称前缀（自动编号 -01, -02…）</div>
              <input
                className="input"
                value={batchPrefix}
                onChange={(e) => setBatchPrefix(e.target.value)}
                placeholder="例如：抽奖-4N / 抽奖-WB"
              />
            </div>
            <div>
              <div className="stat-label" style={{ marginBottom: 4 }}>生成数量（1~200）</div>
              <div className="row-actions">
                <input
                  type="number"
                  min={1}
                  max={200}
                  className="input"
                  style={{ width: 88 }}
                  value={batchCount}
                  onChange={(e) => setBatchCount(e.target.value)}
                />
                {[5, 10, 20, 50].map((n) => (
                  <button
                    type="button"
                    key={n}
                    className={`taco-qpill ${batchCount === String(n) ? 'active' : ''}`}
                    onClick={() => setBatchCount(String(n))}
                  >
                    {n}张
                  </button>
                ))}
              </div>
            </div>
            <div>
              <div className="stat-label" style={{ marginBottom: 4 }}>有效期 / 刷新方式</div>
              <select
                className="select"
                value={batchExpiryMode}
                onChange={(e) => setBatchExpiryMode(e.target.value as ExpiryMode)}
              >
                <option value="ONE_CYCLE">仅本周期有效（16:00 到期）</option>
                <option value="1D">24 小时临时有效</option>
                <option value="7D">7 天有效（每日 16:00 刷新）</option>
                <option value="30D">30 天有效（每日 16:00 刷新）</option>
                <option value="DAILY_1600">长期有效（每日 16:00 刷新）</option>
              </select>
            </div>
            <div>
              <div className="stat-label" style={{ marginBottom: 4 }}>并发上限 / 绑死账号（可选）</div>
              <div className="row-actions">
                <input
                  type="number"
                  min={1}
                  className="input"
                  style={{ width: 78 }}
                  placeholder="并发"
                  value={batchMaxConc}
                  onChange={(e) => setBatchMaxConc(e.target.value)}
                />
                <select
                  className="select"
                  style={{ flex: 1 }}
                  value={batchBoundAccountId}
                  onChange={(e) => setBatchBoundAccountId(e.target.value)}
                >
                  <option value="">自动调度全部账号</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      绑死：{a.label} ({a.tier})
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          <div className="row-actions" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
            <div className="stat-label">勾选本批 Key 授权的模型与每日次数：</div>
            <label className="taco-check-inline">
              <input
                type="checkbox"
                checked={batchAllowAll}
                onChange={(e) => setBatchAllowAll(e.target.checked)}
              />
              开放全部模型
            </label>
          </div>

          {!batchAllowAll && (
            <>
              <div className="taco-extra-model-grid" style={{ marginBottom: 8 }}>
                {ALL_MODELS.map((m) => {
                  const checked = Boolean(batchSelectedModels[m.upstream]);
                  return (
                    <div className={`taco-extra-item ${checked ? 'is-selected' : ''}`} key={m.upstream}>
                      <label className="taco-check-inline" style={{ color: 'var(--text)' }}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setBatchSelectedModels((prev) => ({ ...prev, [m.upstream]: e.target.checked }))
                          }
                        />
                        <span>{m.short}</span>
                      </label>
                      <input
                        type="number"
                        min={0}
                        className="input taco-ml-input"
                        style={{ width: 60 }}
                        placeholder="次数"
                        value={batchModelQuotas[m.upstream] ?? ''}
                        onChange={(e) => {
                          setBatchSelectedModels((prev) => ({ ...prev, [m.upstream]: true }));
                          setBatchModelQuotas((prev) => ({ ...prev, [m.upstream]: e.target.value }));
                        }}
                      />
                    </div>
                  );
                })}
              </div>
              {wbModels.length > 0 && (
                <details style={{ marginBottom: 8 }}>
                  <summary style={{ cursor: 'pointer', fontSize: 12, color: 'var(--text-secondary)' }}>
                    展开单独勾选 WorkBuddy 模型（{wbModels.length} 个，若已选 WB 则自动全含）
                  </summary>
                  <div className="taco-extra-model-grid" style={{ marginTop: 6 }}>
                    {wbModels.map((wm) => {
                      const checked = Boolean(batchSelectedModels[wm.id]);
                      return (
                        <div className={`taco-extra-item ${checked ? 'is-selected' : ''}`} key={wm.id}>
                          <label className="taco-check-inline" style={{ color: 'var(--text)', minWidth: 0 }} title={wm.id}>
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) =>
                                setBatchSelectedModels((prev) => ({ ...prev, [wm.id]: e.target.checked }))
                              }
                            />
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 110 }}>
                              {wm.id}
                            </span>
                          </label>
                          <input
                            type="number"
                            min={0}
                            className="input taco-ml-input"
                            style={{ width: 56 }}
                            placeholder="不限"
                            value={batchModelQuotas[wm.id] ?? ''}
                            onChange={(e) => {
                              setBatchSelectedModels((prev) => ({ ...prev, [wm.id]: true }));
                              setBatchModelQuotas((prev) => ({ ...prev, [wm.id]: e.target.value }));
                            }}
                          />
                        </div>
                      );
                    })}
                  </div>
                </details>
              )}
            </>
          )}

          <div className="row-actions" style={{ justifyContent: 'flex-end', marginTop: 8 }}>
            <button className="btn btn-primary" disabled={batchCreating} onClick={handleBatchGenerate}>
              <Sparkles size={13} /> {batchCreating ? '正在批量生成…' : `立即批量生成 ${batchCount || 0} 把 Key`}
            </button>
          </div>
        </div>

        {batchGeneratedKeys.length > 0 && (
          <div className="taco-section-box" style={{ marginBottom: 12 }}>
            <div className="row-actions" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
              <strong style={{ fontSize: 13 }}>
                已生成本批 {batchGeneratedKeys.length} 把 Key（{batchQuotaHint}）
              </strong>
              <div className="row-actions">
                <button
                  className="btn btn-sm"
                  onClick={() => copy(batchGeneratedKeys.map((k) => k.key).join('\n'), `${batchGeneratedKeys.length} 把 Key`)}
                >
                  <Copy size={12} /> 复制纯 Key
                </button>
                <button className="btn btn-sm" onClick={() => exportBatchFile('json')}>
                  <Download size={12} /> 导出 JSON
                </button>
                <button className="btn btn-sm" onClick={() => exportBatchFile('csv')}>
                  <Download size={12} /> 导出 CSV
                </button>
              </div>
            </div>
            <pre className="pre-box" style={{ maxHeight: 110, fontSize: 11.5, marginBottom: 0 }}>
              {batchGeneratedKeys.map((k) => `${k.name}: ${k.key}`).join('\n')}
            </pre>
          </div>
        )}

        <div className="taco-section-box">
          <div className="row-actions" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
            <div className="stat-label" style={{ margin: 0 }}>
              第 2 步：一键推送 Key 到抽奖站点
            </div>
            <div className="row-actions">
              <button
                type="button"
                className={`taco-qpill ${pushTargetTab === 'LIVE' ? 'active' : ''}`}
                onClick={() => switchPushTargetTab('LIVE')}
              >
                🎬 推到直播开奖站 (:3801)
              </button>
              <button
                type="button"
                className={`taco-qpill ${pushTargetTab === 'BOX' ? 'active' : ''}`}
                onClick={() => switchPushTargetTab('BOX')}
              >
                🎁 推到盲盒抽奖站 (:3103)
              </button>
            </div>
          </div>

          {pushTargetTab === 'LIVE' ? (
            <>
              <div className="grid-2" style={{ marginBottom: 10 }}>
                <div>
                  <div className="stat-label" style={{ marginBottom: 4 }}>直播开奖站地址（本地或公网域名）</div>
                  <input
                    className="input"
                    value={liveLotteryUrl}
                    onChange={(e) => setLiveLotteryUrl(e.target.value)}
                    placeholder="http://127.0.0.1:3801 或 https://live.example.com"
                  />
                </div>
                <div>
                  <div className="stat-label" style={{ marginBottom: 4 }}>直播站房主密码</div>
                  <input
                    type="password"
                    className="input"
                    value={liveHostPassword}
                    onChange={(e) => setLiveHostPassword(e.target.value)}
                    placeholder="直播站 /host 登录密码"
                  />
                </div>
                <div>
                  <div className="stat-label" style={{ marginBottom: 4 }}>本轮奖品名称</div>
                  <input
                    className="input"
                    value={livePrizeName}
                    onChange={(e) => setLivePrizeName(e.target.value)}
                    placeholder="例如：Gemini 4 Carbon 专属名额"
                  />
                </div>
                <div>
                  <div className="stat-label" style={{ marginBottom: 4 }}>奖品补充说明（可选）</div>
                  <input
                    className="input"
                    value={livePrizeDesc}
                    onChange={(e) => setLivePrizeDesc(e.target.value)}
                    placeholder="例如：7天有效 · 每日 16:00 刷新"
                  />
                </div>
              </div>

              <div className="row-actions" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
                <label className="taco-check-inline">
                  <input
                    type="checkbox"
                    checked={liveIncludeUrlInfo}
                    onChange={(e) => setLiveIncludeUrlInfo(e.target.checked)}
                  />
                  附带小锅饭接入地址与实时查余量链接（中奖后可直接复制使用）
                </label>
              </div>

              {livePushResult && (
                <div className="banner" style={{ marginBottom: 10, padding: '8px 12px', fontSize: 12.5 }}>
                  {livePushResult}
                </div>
              )}

              <div className="row-actions" style={{ justifyContent: 'flex-end' }}>
                <button
                  className="btn btn-primary"
                  disabled={liveBusy || batchGeneratedKeys.length === 0}
                  onClick={handlePushBatchToLiveLottery}
                >
                  <Upload size={13} /> {liveBusy ? '推送中…' : `一键推送这 ${batchGeneratedKeys.length} 把 Key 到直播开奖站`}
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="grid-2" style={{ marginBottom: 10 }}>
                <div>
                  <div className="stat-label" style={{ marginBottom: 4 }}>盲盒抽奖站管理后台地址</div>
                  <input
                    className="input"
                    value={lotteryAdminUrl}
                    onChange={(e) => setLotteryAdminUrl(e.target.value)}
                    placeholder="http://127.0.0.1:3103 或 https://admin.example.com"
                  />
                </div>
                <div>
                  <div className="stat-label" style={{ marginBottom: 4 }}>抽奖站直推 API Token (X-Admin-Token)</div>
                  <div className="row-actions">
                    <input
                      type="password"
                      className="input"
                      style={{ flex: 1 }}
                      value={lotteryAdminToken}
                      onChange={(e) => setLotteryAdminToken(e.target.value)}
                      placeholder="从抽奖站后台「概览与连接」复制"
                    />
                    <button className="btn btn-sm" disabled={lotteryBusy} onClick={handleFetchLotteryPrizes}>
                      <RefreshCw size={12} /> 拉取奖池
                    </button>
                  </div>
                </div>
              </div>

              <div className="row-actions" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
                <label className="taco-check-inline">
                  <input
                    type="checkbox"
                    checked={lotteryCreateNewPrize}
                    onChange={(e) => setLotteryCreateNewPrize(e.target.checked)}
                  />
                  推送时顺便新建一个模型奖池
                </label>
                {!lotteryCreateNewPrize && (
                  <select
                    className="select"
                    style={{ width: 280 }}
                    value={lotteryTargetPrizeId}
                    onChange={(e) => setLotteryTargetPrizeId(e.target.value)}
                  >
                    {lotteryPrizes.length === 0 ? (
                      <option value="">请先点击「拉取奖池」或勾选新建</option>
                    ) : (
                      lotteryPrizes.map((p) => (
                        <option key={p.id} value={p.id}>
                          [{p.rarity}] {p.name}（余 {p.availableKeys}）
                        </option>
                      ))
                    )}
                  </select>
                )}
              </div>

              {lotteryCreateNewPrize && (
                <div className="grid-2" style={{ marginBottom: 10 }}>
                  <div>
                    <div className="stat-label" style={{ marginBottom: 4 }}>新奖池名称</div>
                    <input
                      className="input"
                      value={lotteryNewPrizeName}
                      onChange={(e) => setLotteryNewPrizeName(e.target.value)}
                      placeholder="例如：Gemini 4 Neon · 30次体验卡"
                    />
                  </div>
                  <div className="row-actions" style={{ alignItems: 'flex-end' }}>
                    <div style={{ flex: 1 }}>
                      <div className="stat-label" style={{ marginBottom: 4 }}>稀有度</div>
                      <select
                        className="select"
                        value={lotteryNewPrizeRarity}
                        onChange={(e) => setLotteryNewPrizeRarity(e.target.value)}
                      >
                        <option value="SSR">SSR</option>
                        <option value="SR">SR</option>
                        <option value="R">R</option>
                        <option value="N">N</option>
                      </select>
                    </div>
                    <div style={{ flex: 1 }}>
                      <div className="stat-label" style={{ marginBottom: 4 }}>抽奖权重</div>
                      <input
                        type="number"
                        min={1}
                        className="input"
                        value={lotteryNewPrizeWeight}
                        onChange={(e) => setLotteryNewPrizeWeight(e.target.value)}
                      />
                    </div>
                  </div>
                </div>
              )}

              {lotteryPushResult && (
                <div className="banner" style={{ marginBottom: 10, padding: '8px 12px', fontSize: 12.5 }}>
                  {lotteryPushResult}
                </div>
              )}

              <div className="row-actions" style={{ justifyContent: 'flex-end' }}>
                <button
                  className="btn btn-primary"
                  disabled={lotteryBusy || batchGeneratedKeys.length === 0}
                  onClick={handlePushBatchToLottery}
                >
                  <Upload size={13} /> {lotteryBusy ? '推送中…' : `一键推送这 ${batchGeneratedKeys.length} 把 Key 到盲盒抽奖站`}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
