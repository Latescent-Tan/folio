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
  type TransportMode,
} from '../../platform/transport';
import { CorsNoticeCard } from '../../components/CorsNoticeCard';
import type { BalanceBannerItem } from '../../components/BalanceWarningBanner';
import { SlotBalancePanel } from './SlotBalancePanel';
import { SimulationPanel } from './SimulationPanel';
import { useI18n, type TranslationKey } from '../../i18n';

const SLOT_I18N_KEYS: Record<
  SlotId,
  {
    title: TranslationKey;
    shortTitle: TranslationKey;
    badge: TranslationKey;
    desc: TranslationKey;
    warn?: TranslationKey;
  }
> = {
  vision: {
    title: 'settings.slot.vision.title',
    shortTitle: 'settings.slot.vision.shortTitle',
    badge: 'settings.slot.vision.badge',
    desc: 'settings.slot.vision.desc',
    warn: 'settings.slot.vision.warn',
  },
  review: {
    title: 'settings.slot.review.title',
    shortTitle: 'settings.slot.review.shortTitle',
    badge: 'settings.slot.review.badge',
    desc: 'settings.slot.review.desc',
  },
  transcribe: {
    title: 'settings.slot.transcribe.title',
    shortTitle: 'settings.slot.transcribe.shortTitle',
    badge: 'settings.slot.transcribe.badge',
    desc: 'settings.slot.transcribe.desc',
    warn: 'settings.slot.transcribe.warn',
  },
  fallback: {
    title: 'settings.slot.fallback.title',
    shortTitle: 'settings.slot.fallback.shortTitle',
    badge: 'settings.slot.fallback.badge',
    desc: 'settings.slot.fallback.desc',
  },
};

const PRESET_I18N_KEYS: Record<PresetId, { name: TranslationKey; hint: TranslationKey }> = {
  deepseek: { name: 'settings.preset.deepseek.name', hint: 'settings.preset.deepseek.hint' },
  kimi_cn: { name: 'settings.preset.kimi_cn.name', hint: 'settings.preset.kimi_cn.hint' },
  kimi_global: { name: 'settings.preset.kimi_global.name', hint: 'settings.preset.kimi_global.hint' },
  siliconflow_cn: {
    name: 'settings.preset.siliconflow_cn.name',
    hint: 'settings.preset.siliconflow_cn.hint',
  },
  siliconflow_global: {
    name: 'settings.preset.siliconflow_global.name',
    hint: 'settings.preset.siliconflow_global.hint',
  },
  openrouter: { name: 'settings.preset.openrouter.name', hint: 'settings.preset.openrouter.hint' },
  custom: { name: 'settings.preset.custom.name', hint: 'settings.preset.custom.hint' },
};

const TRANSPORT_I18N_KEYS: Record<
  TransportMode,
  { title: TranslationKey; stage: TranslationKey; summary: TranslationKey }
> = {
  browser_direct: {
    title: 'settings.transport.browser_direct.title',
    stage: 'settings.transport.browser_direct.stage',
    summary: 'settings.transport.browser_direct.summary',
  },
  native_http: {
    title: 'settings.transport.native_http.title',
    stage: 'settings.transport.native_http.stage',
    summary: 'settings.transport.native_http.summary',
  },
  stateless_proxy: {
    title: 'settings.transport.stateless_proxy.title',
    stage: 'settings.transport.stateless_proxy.stage',
    summary: 'settings.transport.stateless_proxy.summary',
  },
};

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
      setSaveTip(t('settings.saveTip'));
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
        setBalanceNotice(t('settings.balanceCorsMsg'));
      } else if (res.error?.kind === 'billing_exhausted') {
        onAiError(res.error, false);
      } else {
        setBalanceNotice(res.error?.message ?? res.note ?? t('settings.balanceFetchFail'));
      }
      return;
    }

    setBalanceNotice(
      res.isBelowThreshold
        ? t('settings.balanceLow')
        : t('settings.balanceOk'),
    );
    onConfigsChanged();
  };

  const handleResetCycle = async () => {
    if (!draft) return;
    await resetSlotCycleUsage(draft.slotId);
    onConfigsChanged();
    setBalanceNotice(t('settings.cycleReset'));
  };

  if (!draft) return null;

  const slotKeys = SLOT_I18N_KEYS[selectedSlot];
  const presetKeys = PRESET_I18N_KEYS[draft.presetId] ?? PRESET_I18N_KEYS.custom;

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)] sm:text-2xl">
          {t('settings.title')}
        </h1>
        <p className="mt-0.5 text-sm text-[var(--text-secondary)]">
          {t('settings.subtitle')}
        </p>
      </div>

      {/* 隐私安全承诺 */}
      <div className="flex items-start gap-2.5 rounded-2xl border border-[var(--divider-subtle)] bg-[var(--accent-container)]/45 px-4 py-3 text-xs leading-relaxed text-[var(--text-secondary)]">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
        <span>{t('settings.privacyNote')}</span>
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
          const itemKeys = SLOT_I18N_KEYS[id];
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
                <span className="text-sm font-semibold text-[var(--text-primary)]">
                  {t(itemKeys.shortTitle)}
                </span>
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                    id === 'transcribe'
                      ? 'bg-[var(--sem-warn-bg)] text-[var(--sem-warn-fg)]'
                      : 'bg-[var(--surface-container)] text-[var(--accent-primary)]'
                  }`}
                >
                  {t(itemKeys.badge)}
                </span>
              </div>
              <span className="mt-1 truncate text-[11px] text-[var(--text-secondary)]">
                {configured
                  ? t('settings.slotConfigured', { model: cfg?.model ?? '' })
                  : t('settings.slotUnconfigured')}
              </span>
            </button>
          );
        })}
      </div>

      {/* 当前槽位表单卡片 */}
      <div className="folio-card space-y-4 rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-4 shadow-xs sm:p-6">
        <div>
          <h2 className="text-base font-semibold text-[var(--text-primary)]">{t(slotKeys.title)}</h2>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">{t(slotKeys.desc)}</p>
        </div>

        {slotKeys.warn && (
          <div className="flex items-start gap-2 rounded-xl border border-[var(--sem-warn-fg)]/25 bg-[var(--sem-warn-bg)] px-3.5 py-2.5 text-xs leading-relaxed text-[var(--sem-warn-fg)]">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{t(slotKeys.warn)}</span>
          </div>
        )}

        {/* 7 大服务商预设 */}
        <div>
          <span className="block text-xs font-medium text-[var(--text-secondary)]">
            {t('settings.presetsLabel')}
          </span>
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
                {t(PRESET_I18N_KEYS[p.id].name)}
              </button>
            ))}
          </div>
          <p className="mt-1 text-[11px] text-[var(--text-tertiary)]">{t(presetKeys.hint)}</p>
        </div>

        {/* Base URL / API Key / 自定义模型名称 / 充值链接 */}
        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)]">
              {t('settings.baseUrlLabel')}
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
              {t('settings.apiKeyLabel')}
            </label>
            <div className="relative mt-1">
              <input
                type={showKey ? 'text' : 'password'}
                value={draft.apiKey}
                onChange={(e) => updateField('apiKey', e.target.value)}
                placeholder={t('settings.apiKeyPlaceholder')}
                autoComplete="off"
                className="w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] py-2 pl-3 pr-10 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowKey((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                aria-label={showKey ? t('settings.hideKeyAria') : t('settings.showKeyAria')}
              >
                {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)]">
              {t('settings.modelLabel')}
            </label>
            <input
              type="text"
              value={draft.model}
              onChange={(e) => updateField('model', e.target.value)}
              placeholder={t('settings.modelPlaceholder', { example: meta.exampleModels[0] })}
              className="mt-1 w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:bg-[var(--surface-base)] focus:outline-none"
            />
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-[var(--text-tertiary)]">
                {t('settings.samplesLabel')}
              </span>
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
              {t('settings.rechargeLabel')}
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
            {t('settings.saveBtn')}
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
            {meta.testStrategy === 'validate_only'
              ? t('settings.testValidateBtn')
              : t('settings.testConnBtn')}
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
              {t('settings.testAudioBtn')}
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

      {/* 平板手写与 Beta 诊断开关 */}
      <div className="folio-card flex flex-col gap-3 rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] p-4 shadow-xs sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="flex items-center gap-1.5 text-sm font-semibold text-[var(--text-primary)]">
            <Activity className="h-4 w-4 text-[var(--accent-primary)]" />
            {t('settings.diagTitle')}
          </h3>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
            {t('settings.diagDesc')}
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
          <span>{betaDiagnosticsEnabled ? t('more.diagOn') : t('more.diagOff')}</span>
        </label>
      </div>

      {/* 验收模拟演示面板 */}
      <SimulationPanel
        onSimulateError={(err) => onAiError(err, true)}
        onSimulateBanner={onAddSimulatedBanner}
        onSimulateCors={() =>
          setCorsNotice({
            providerName: t('sim.corsProvider'),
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
          {t('settings.transportTitle')}
        </h3>
        <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-3">
          {TRANSPORT_ROADMAP_ITEMS.map((item) => {
            const isActive = getActiveTransportMode() === item.mode;
            const modeKeys = TRANSPORT_I18N_KEYS[item.mode];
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
                  <span className="font-semibold text-[var(--text-primary)]">
                    {t(modeKeys.title)}
                  </span>
                  <span
                    className={`shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-medium ${
                      isActive ? 'bg-[var(--accent-primary)] text-[var(--accent-on-primary)]' : 'bg-[var(--accent-container)] text-[var(--accent-primary)]'
                    }`}
                  >
                    {isActive ? t('settings.transportActive') : t(modeKeys.stage)}
                  </span>
                </div>
                <p className="mt-1.5 text-[var(--text-secondary)]">{t(modeKeys.summary)}</p>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
