import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { Layers, RotateCcw } from 'lucide-react';
import { pressDepth, stepSpring } from '../../theme/lens';
import { FolioLogo } from '../../components/FolioLogo';
import { useI18n } from '../../i18n';
import {
  GLASS_DEFAULTS, currentGlass, reducedTransparency, setGlass, supportsGlassBlur,
  type GlassSettings,
} from '../../theme/glass';

function GlassArt() {
  return (
    <div className="glass-art">
      <span className="glass-brand">
        <FolioLogo variant="compact" idPrefix="folio-glass-sample" className="h-8 w-8" />
        Folio
      </span>
    </div>
  );
}

function GlassSample({ active }: { active: boolean }) {
  const motion = useRef({
    frame: 0, last: 0, since: 0, force: 0, held: false, x: 0, y: 0,
    horizontal: { position: 0, velocity: 0 }, vertical: { position: 0, velocity: 0 },
    lift: { position: 0, velocity: 0 },
  });
  useEffect(() => () => cancelAnimationFrame(motion.current.frame), []);

  function animate(scene: HTMLDivElement) {
    const m = motion.current;
    if (m.frame) return;
    m.last = performance.now();
    function tick(now: number) {
      const dt = (now - m.last) / 1000;
      m.last = now;
      const depth = pressDepth((now - m.since) / 1000, m.x, m.force);
      const x = stepSpring(m.horizontal, m.x, dt, m.held ? 62 : 19, m.held ? 0.85 : 0.58);
      const y = stepSpring(m.vertical, m.y, dt, m.held ? 54 : 21, m.held ? 0.85 : 0.61);
      const up = stepSpring(m.lift, m.held ? 0.46 + depth * 0.54 : 0, dt, 32, 0.7);
      const lag = Math.tanh(m.horizontal.velocity / 600);
      const lift = Math.max(0, m.lift.position);
      const style = scene.style;
      style.setProperty('--pull-x', m.horizontal.position + 'px');
      style.setProperty('--pull-y', m.vertical.position + 'px');
      style.setProperty('--lift', String(lift));
      style.setProperty('--zoom', String(1.10 + lift * 0.115));
      style.setProperty('--stretch', String(Math.abs(lag)));
      style.setProperty('--light-x', 50 + 20 * lag + '%');
      const done = x && y && up && (!m.held || depth === 1);
      m.frame = done ? 0 : requestAnimationFrame(tick);
    }
    m.frame = requestAnimationFrame(tick);
  }

  function follow(e: PointerEvent<HTMLDivElement>) {
    const scene = e.currentTarget;
    if (!scene.hasPointerCapture(e.pointerId)) return;
    const bounds = scene.getBoundingClientRect();
    const max = Math.max(0, bounds.width / 2 - 71);
    const m = motion.current;
    m.x = Math.max(-max, Math.min(max, e.clientX - bounds.left - bounds.width / 2));
    m.y = 15 * Math.tanh((e.clientY - bounds.top - bounds.height / 2) / 25);
    m.force = e.pressure;
    animate(scene);
  }

  function begin(e: PointerEvent<HTMLDivElement>) {
    if (!e.isPrimary || e.button !== 0 || !active ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch { return; }
    motion.current.since = performance.now();
    motion.current.held = true;
    e.currentTarget.dataset.pulling = 'true';
    follow(e);
  }

  function release(e: PointerEvent<HTMLDivElement>) {
    if (!e.isPrimary || !motion.current.held) return;
    delete e.currentTarget.dataset.pulling;
    Object.assign(motion.current, { held: false, x: 0, y: 0 });
    animate(e.currentTarget);
  }

  return (
    <div className="glass-sample" aria-hidden="true" onPointerDown={begin} onPointerMove={follow}
      onLostPointerCapture={release} onPointerUp={release} onPointerCancel={release}>
      <GlassArt />
      <div className="glass-sample-lens">
        <div className="glass-sample-optics"><GlassArt /></div>
      </div>
    </div>
  );
}

export function GlassSettingsCard() {
  const { t } = useI18n();
  const [settings, setSettings] = useState(currentGlass);
  const [reduced, setReduced] = useState(() => window.matchMedia(reducedTransparency).matches);
  const blurSupported = supportsGlassBlur();
  const active = settings.enabled && !reduced;
  useEffect(() => {
    const media = window.matchMedia(reducedTransparency);
    const sync = () => setReduced(media.matches);
    if (media.addEventListener) {
      media.addEventListener('change', sync);
      return () => media.removeEventListener('change', sync);
    }
    media.addListener(sync);
    return () => media.removeListener(sync);
  }, []);

  function change(next: Partial<GlassSettings>) {
    const value = { ...settings, ...next };
    setSettings(value);
    setGlass(value);
  }
  const opacity = Math.round(settings.opacity * 100);
  return (
    <section className="folio-card glass-settings rounded-3xl bg-[var(--surface-container)] p-4 sm:p-5"
      aria-labelledby="glass-title">
      <div className="flex items-center gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--accent-container)] text-[var(--accent-on-container)]">
          <Layers size={18} strokeWidth={1.75} />
        </span>
        <h2 id="glass-title" className="min-w-0 flex-1 text-sm font-semibold">{t('glass.title')}</h2>
        <button type="button" role="switch" aria-checked={active} aria-labelledby="glass-title"
          disabled={reduced} className="glass-switch" onClick={() => change({ enabled: !settings.enabled })}>
          <span />
        </button>
      </div>
      <GlassSample active={active} />
      {(reduced || !blurSupported) && (
        <p role="status" className="my-2 text-xs text-[var(--text-secondary)]">
          {t(reduced ? 'glass.reduced' : 'glass.noBlur')}
        </p>
      )}
      <label className="glass-slider" style={{ '--fill': (opacity - 45) * 2 + '%' } as CSSProperties}>
        <span>{t('glass.opacity')}</span>
        <output htmlFor="glass-opacity">{opacity}%</output>
        <input id="glass-opacity" type="range" min={45} max={95} step={1}
          disabled={!active} value={opacity} aria-valuetext={opacity + '%'}
          aria-label={t('glass.opacity')} onChange={e => change({ opacity: Number(e.target.value) / 100 })} />
      </label>
      <label className="glass-slider" style={{ '--fill': settings.blur * 5 + '%' } as CSSProperties}>
        <span>{t('glass.blur')}</span>
        <output htmlFor="glass-blur">{settings.blur} px</output>
        <input id="glass-blur" type="range" min={0} max={20} step={1}
          disabled={!active || !blurSupported} value={settings.blur} aria-valuetext={settings.blur + ' px'}
          aria-label={t('glass.blur')} onChange={e => change({ blur: Number(e.target.value) })} />
      </label>
      <button type="button" onClick={() => change(GLASS_DEFAULTS)}
        className="inline-flex min-h-11 items-center gap-1.5 rounded-full px-1 text-xs font-medium text-[var(--accent-primary)]">
        <RotateCcw size={14} />
        {t('glass.reset')}
      </button>
    </section>
  );
}
