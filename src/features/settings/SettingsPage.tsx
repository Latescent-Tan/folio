import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  Save,
  ShieldCheck,
  Wifi,
} from 'lucide-react';
import { db } from '../../db/database';
import type { PresetId, SlotConfig, SlotId } from '../../db/types';
import {
  PRESET_LIST,
  PROVIDER_PRESETS,
  SLOT_METADATA,
  SLOT_ORDER,
} from '../../services/ai/presets';
import {
  fetchActiveBalance,
  getSlotCycleUsage,
  resetSlotCycleUsage,
  type CycleUsageSummary,
} from '../../services/ai/balance';
import { testSlotConnection, type SlotTestResult } from '../../services/ai/client';
import { testTranscribeAudioConnection } from '../../services/ai/transcribe';
import type { ClassifiedAiError } from '../../services/ai/errorGuard';
import {
  TRANSPORT_ROADMAP_ITEMS,
  getActiveTransportMode,
} from '../../platform/transport';
import { CorsNoticeCard } from '../../components/CorsNoticeCard';
import type { BalanceBannerItem } from '../../components/BalanceWarningBanner';
import { SlotBalancePanel } from './SlotBalancePanel';
import { SimulationPanel } from './SimulationPanel';
import { useI18n } from '../../i18n';

interface SettingsPageProps {
  configs: SlotConfig[];
  initialSlot?: SlotId;
  onConfigsChanged: () => void;
  onAiError: (error: ClassifiedAiError, simulated?: boolean) => void;
  onAddSimulatedBanner: (item: BalanceBannerItem) => void;
  onClearSimulations: () => void;
}

export function SettingsPage({
  configs,
  initialSlot = 'vision',
  onConfigsChanged,
  onAiError,
  onAddSimulatedBanner,
  onClearSimulations,
}: SettingsPageProps) {
  const { t } = useI18n();
  const [selectedSlot, setSelectedSlot] = useState<SlotId>(initialSlot);
  const [draft, setDraft] = useState<SlotConfig | null>(null);
  const [showKey, setShowKey] = useState(false);
  const [saveTip, setSaveTip] = useState('');
  const [isTesting, setIsTesting] = useState(false);
  const [isTestingAudio, setIsTestingAudio] = useState(false);
  const [testResult, setTestResult] = useState<SlotTestResult | null>(null);
  const [isRefreshingBalance, setIsRefreshingBalance] = useState(false);
  const [balanceNotice, setBalanceNotice] = useState('');
  const [cycleUsage, setCycleUsage] = useState<CycleUsageSummary | undefined>(undefined);
  const [corsNotice, setCorsNotice] = useState<{ providerName?: string; detailText?: string } | null>(null);
  const betaDiagRow = useLiveQuery(
    () => db.appSettings.get('betaPenDiagnostics'),
    [],
    undefined,
  );
  const betaDiagnosticsEnabled = Boolean(betaDiagRow?.value);

  useEffect(() => {
    setSelectedSlot(initialSlot);
  }, [initialSlot]);

  useEffect(() => {
    const found = configs.find((c) => c.slotId === selectedSlot);
    if (found) {
      setDraft({ ...found });
      setTestResult(null);
      setBalanceNotice('');
      setSaveTip('');
      setShowKey(false);
      void getSlotCycleUsage(found).then(setCycleUsage);
    }
  }, [selectedSlot, configs]);

  const meta = SLOT_METADATA[selectedSlot];

  const updateField = <K extends keyof SlotConfig>(key: K, value: SlotConfig[K]) => {
    setDraft((prev) => (prev ? { ...prev, [key]: value } : prev));
  };

  const applyPreset = (presetId: PresetId) => {
    const p = PROVIDER_PRESETS[presetId];
    setDraft((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        presetId,
        baseUrl: p.baseUrl,
        rechargeUrl: p.rechargeUrl,
        balanceMode: p.balanceMode,
        budgetCurrency: p.defaultCurrency,
        inputPricePer1M: p.defaultInputPrice,
        outputPricePer1M: p.defaultOutputPrice,
      };
    });
    setTestResult(null);
    setBalanceNotice('');
  };

  const saveDraft = async (silent = false): Promise<SlotConfig | null> => {
    if (!draft) return null;
    const toSave: SlotConfig = { ...draft, updatedAt: Date.now() };
    await db.slotConfigs.put(toSave);
    onConfigsChanged();
    if (!silent) {
      setSaveTip('已安全保存到本机浏览器 IndexedDB（不会上传）。');
    }
    return toSave;
  };

  const handleTest = async () => {
    const saved = await saveDraft(true);
    if (!saved) return;
    setIsTesting(true);
    setTestResult(null);
    setCorsNotice(null);

    const res = await testSlotConnection(saved);
    setIsTesting(false);
    setTestResult(res);

    if (res.error) {
      if (res.error.kind === 'cors_or_network') {
        setCorsNotice({
          providerName: res.error.providerName,
          detailText: res.error.rawSnippet,
        });
      } else if (res.error.kind === 'billing_exhausted') {
        onAiError(res.error, false);
      }
    }
    const freshUsage = await getSlotCycleUsage(saved);
    setCycleUsage(freshUsage);
    onConfigsChanged();
  };

  const handleTestAudio = async () => {
    const saved = await saveDraft(true);
    if (!saved) return;
    setIsTestingAudio(true);
    setTestResult(null);
    setCorsNotice(null);

    const res = await testTranscribeAudioConnection(saved);
    setIsTestingAudio(false);
    setTestResult(res);

    if (res.error) {
      if (res.error.kind === 'cors_or_network') {
        setCorsNotice({
          providerName: res.error.providerName,
          detailText: res.error.rawSnippet,
        });
      } else if (res.error.kind === 'billing_exhausted') {
        onAiError(res.error, false);
      }
    }
    const freshUsage = await getSlotCycleUsage(saved);
    setCycleUsage(freshUsage);
    onConfigsChanged();
  };

  const handleRefreshBalance = async () => {
    const saved = await saveDraft(true);
    if (!saved) return;
    setIsRefreshingBalance(true);
    setBalanceNotice('');
    setCorsNotice(null);

    const res = await fetchActiveBalance(saved);
    setIsRefreshingBalance(false);

    if (!res.ok) {
      if (res.error?.kind === 'cors_or_network') {
        setCorsNotice({
          providerName: res.error.providerName,
          detailText: res.error.rawSnippet,
        });
        setBalanceNotice('刷新余额被浏览器跨域（CORS）拦住，请看上方大白话说明卡片。');
      } else if (res.error?.kind === 'billing_exhausted') {
        onAiError(res.error, false);
      } else {
        setBalanceNotice(res.error?.message ?? res.note ?? '未能查到余额，请检查 Key 或稍后重试。');
      }
      return;
    }

    setBalanceNotice(
      res.isBelowThreshold
        ? '已刷新！当前余额已低于提醒阈值，页面顶部已亮起温和提醒横幅。'
        : '余额刷新成功！当前额度充足。',
    );
    onConfigsChanged();
  };

  const handleResetCycle = async () => {
    if (!draft) return;
    await resetSlotCycleUsage(draft.slotId);
    onConfigsChanged();
    setBalanceNotice('已重置本周期本地估算记账。');
  };

  if (!draft) return null;

  const preset = PROVIDER_PRESETS[draft.presetId] ?? PROVIDER_PRESETS.custom;

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)] sm:text-2xl">
          模型与 API Key 设置
        </h1>
        <p className="mt-0.5 text-sm text-[var(--text-secondary)]">
          自带密钥（BYOK）模式：统一 OpenAI 兼容格式，所有 Key 仅保存在本机浏览器，绝不硬编码或上传。
        </p>
      </div>

      {/* 隐私安全承诺 */}
      <div className="flex items-start gap-2.5 rounded-2xl border border-[var(--divider-subtle)] bg-[var(--accent-container)]/45 px-4 py-3 text-xs leading-relaxed text-[var(--text-secondary)]">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
        <span>
          本软件代码中<strong>没有写死任何真实 API Key</strong>，也不会向你索取 Key。填写的密钥默认掩码隐藏，仅存在当前设备的 IndexedDB 本地数据库里。
        </span>
      </div>

      {corsNotice && (
        <CorsNoticeCard
          providerName={corsNotice.providerName}
          detailText={corsNotice.detailText}
          onDismiss={() => setCorsNotice(null)}
        />
      )}

      {/* 4 槽位切换栏 */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        {SLOT_ORDER.map((id) => {
          const item = SLOT_METADATA[id];
          const cfg = configs.find((c) => c.slotId === id);
          const configured = Boolean(cfg?.apiKey.trim() && cfg?.model.trim());
          const active = selectedSlot === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setSelectedSlot(id)}
              className={`flex flex-col items-start rounded-2xl border p-3 text-left transition ${
                active
                  ? 'border-[var(--accent-primary)] bg-[var(--accent-container)] shadow-xs'
                  : 'border-[var(--divider)] bg-[var(--surface-container)] hover:bg-[var(--surface-hover)]'
              }`}
            >
              <div className="flex w-full items-center justify-between gap-1">
                <span className="text-sm font-semibold text-[var(--text-primary)]">{item.shortTitle}</span>
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                    id === 'transcribe'
                      ? 'bg-[var(--sem-warn-bg)] text-[var(--sem-warn-fg)]'
                      : 'bg-[var(--surface-container)] text-[var(--accent-primary)]'
                  }`}
                >
                  {item.badge}
                </span>
              </div>
              <span className="mt-1 truncate text-[11px] text-[var(--text-secondary)]">
                {configured ? `已配置 · ${cfg?.model}` : '未填写 Key'}
              </span>
            </button>
          );
        })}
      </div>

      {/* 当前槽位表单卡片 */}
      <div className="space-y-4 rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-4 shadow-xs sm:p-6">
        <div>
          <h2 className="text-base font-semibold text-[var(--text-primary)]">{meta.title}</h2>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">{meta.description}</p>
        </div>

        {meta.warning && (
          <div className="flex items-start gap-2 rounded-xl border border-[var(--sem-warn-fg)]/25 bg-[var(--sem-warn-bg)] px-3.5 py-2.5 text-xs leading-relaxed text-[var(--sem-warn-fg)]">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{meta.warning}</span>
          </div>
        )}

        {/* 7 大服务商预设 */}
        <div>
          <span className="block text-xs font-medium text-[var(--text-secondary)]">快速选择服务商预设</span>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {PRESET_LIST.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => applyPreset(p.id)}
                className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                  draft.presetId === p.id
                    ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--accent-on-primary)]'
                    : 'border-[var(--divider)] bg-[var(--surface-hover)] text-[var(--text-primary)] hover:bg-[#EFECE2]'
                }`}
              >
                {p.shortName}
              </button>
            ))}
          </div>
          <p className="mt-1 text-[11px] text-[var(--text-tertiary)]">{preset.balanceHint}</p>
        </div>

        {/* Base URL / API Key / 自定义模型名称 / 充值链接 */}
        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)]">
              Base URL（可手动修改）
            </label>
            <input
              type="text"
              value={draft.baseUrl}
              onChange={(e) => updateField('baseUrl', e.target.value)}
              placeholder="https://api.example.com/v1"
              className="mt-1 w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)]">
              API Key（仅本地保存，默认掩码）
            </label>
            <div className="relative mt-1">
              <input
                type={showKey ? 'text' : 'password'}
                value={draft.apiKey}
                onChange={(e) => updateField('apiKey', e.target.value)}
                placeholder="在此粘贴你自己的 API Key"
                autoComplete="off"
                className="w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] py-2 pl-3 pr-10 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowKey((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                aria-label={showKey ? '隐藏 API Key' : '显示 API Key'}
              >
                {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)]">
              自定义模型名称（不写死下拉列表）
            </label>
            <input
              type="text"
              value={draft.model}
              onChange={(e) => updateField('model', e.target.value)}
              placeholder={`例如：${meta.exampleModels[0]}`}
              className="mt-1 w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
            />
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-[var(--text-tertiary)]">常用示例：</span>
              {meta.exampleModels.map((sample) => (
                <button
                  key={sample}
                  type="button"
                  onClick={() => updateField('model', sample)}
                  className="rounded bg-[var(--surface-base)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--accent-primary)] hover:bg-[var(--accent-container)]"
                >
                  {sample}
                </button>
              ))}
            </div>
            <p className="mt-1 break-words text-[11px] leading-relaxed text-[var(--text-tertiary)]">
              {t('settings.modelPrefixHint')}
            </p>
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)]">
              官方充值页面 URL（欠费弹窗跳转用）
            </label>
            <input
              type="text"
              value={draft.rechargeUrl}
              onChange={(e) => updateField('rechargeUrl', e.target.value)}
              placeholder="https://platform.example.com/billing"
              className="mt-1 w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
            />
          </div>
        </div>

        {/* 操作按钮 */}
        <div className="flex flex-wrap items-center gap-2.5 pt-1">
          <button
            type="button"
            onClick={() => void saveDraft(false)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent-primary)] px-4 py-2 text-sm font-medium text-[var(--accent-on-primary)] hover:bg-[var(--accent-hover)]"
          >
            <Save className="h-4 w-4" />
            保存配置
          </button>

          <button
            type="button"
            disabled={isTesting}
            onClick={() => void handleTest()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--accent-primary)]/30 bg-[var(--accent-container)] px-4 py-2 text-sm font-medium text-[var(--accent-primary)] hover:bg-[var(--surface-hover-strong)] disabled:opacity-60"
          >
            {isTesting ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Wifi className="h-4 w-4" />
            )}
            {meta.testStrategy === 'validate_only' ? '保存并校验格式' : '测试连接'}
          </button>

          {selectedSlot === 'transcribe' && (
            <button
              type="button"
              disabled={isTestingAudio}
              onClick={() => void handleTestAudio()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--sem-warn-fg)]/25 bg-[var(--sem-warn-bg)] px-4 py-2 text-sm font-medium text-[var(--sem-warn-fg)] hover:bg-[var(--sem-warn-bg)] disabled:opacity-60"
            >
              {isTestingAudio ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Wifi className="h-4 w-4" />
              )}
              发送 1 秒静音测试音实测接口
            </button>
          )}

          {saveTip && (
            <span className="inline-flex items-center gap-1 text-xs text-[var(--accent-primary)]">
              <CheckCircle2 className="h-3.5 w-3.5" />
              {saveTip}
            </span>
          )}
        </div>

        {testResult && (
          <div
            className={`break-words rounded-xl border px-3.5 py-2.5 text-xs leading-relaxed ${
              testResult.ok
                ? 'border-[var(--accent-primary)]/25 bg-[var(--accent-container)] text-[var(--accent-on-container)]'
                : 'border-[var(--sem-danger-fg)]/25 bg-[var(--sem-danger-bg)] text-[var(--sem-danger-fg)]'
            }`}
          >
            {testResult.message}
          </div>
        )}

        {/* 第一层 / 第二层余额与记账面板 */}
        <SlotBalancePanel
          config={draft}
          cycleUsage={cycleUsage}
          isRefreshing={isRefreshingBalance}
          refreshNotice={balanceNotice}
          onUpdateField={updateField}
          onRefreshBalance={() => void handleRefreshBalance()}
          onResetCycle={() => void handleResetCycle()}
        />
      </div>

      {/* vivo 平板手写与 Beta 诊断开关 */}
      <div className="flex flex-col gap-3 rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-4 shadow-xs sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="flex items-center gap-1.5 text-sm font-semibold text-[var(--text-primary)]">
            <Activity className="h-4 w-4 text-[var(--accent-primary)]" />
            平板手写与 Beta 诊断信息
          </h3>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
            开启后，文档批注画布角落会显示极简浮标，实时展示 pointerType（pen / touch / mouse）、压感值、单次采样点数及 UA/WebView 信息，方便实机反馈触控笔适配情况（与批注工具栏实时联动）。
          </p>
        </div>
        <label className="inline-flex shrink-0 cursor-pointer items-center gap-2 rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)]">
          <input
            type="checkbox"
            checked={betaDiagnosticsEnabled}
            onChange={(e) =>
              void db.appSettings.put({
                key: 'betaPenDiagnostics',
                value: e.target.checked,
              })
            }
            className="rounded border-[var(--divider)] text-[var(--accent-primary)] accent-[var(--accent-primary)]"
          />
          <span>{betaDiagnosticsEnabled ? '已开启诊断浮标' : '默认关闭'}</span>
        </label>
      </div>

      {/* 验收模拟演示面板 */}
      <SimulationPanel
        onSimulateError={(err) => onAiError(err, true)}
        onSimulateBanner={onAddSimulatedBanner}
        onSimulateCors={() =>
          setCorsNotice({
            providerName: 'DeepSeek / 某未开放网页跨域接口（模拟演示）',
            detailText: 'TypeError: Failed to fetch',
          })
        }
        onClearSimulations={() => {
          setCorsNotice(null);
          onClearSimulations();
        }}
      />

      {/* 网络通道与未来演进说明 */}
      <div className="rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-4 sm:p-5">
        <h3 className="text-sm font-semibold text-[var(--text-primary)]">
          网络请求通道与跨域（CORS）演进方案
        </h3>
        <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-3">
          {TRANSPORT_ROADMAP_ITEMS.map((item) => {
            const isActive = getActiveTransportMode() === item.mode;
            return (
              <div
                key={item.mode}
                className={`rounded-xl border p-3 text-xs leading-relaxed ${
                  isActive
                    ? 'border-[var(--accent-primary)] bg-[var(--accent-container)]'
                    : 'border-[var(--divider-subtle)] bg-[var(--surface-hover)]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--text-primary)]">{item.title}</span>
                  <span
                    className={`shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-medium ${
                      isActive ? 'bg-[var(--accent-primary)] text-[var(--accent-on-primary)]' : 'bg-[var(--accent-container)] text-[var(--accent-primary)]'
                    }`}
                  >
                    {isActive ? '当前已启用' : item.stage}
                  </span>
                </div>
                <p className="mt-1.5 text-[var(--text-secondary)]">{item.summary}</p>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
