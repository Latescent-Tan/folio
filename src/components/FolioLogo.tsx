import { useId } from 'react';

interface FolioLogoProps {
  className?: string;
  /** full: 开屏/关于页/欢迎大标完整 5 层精修；compact: 顶栏/侧栏 24–36px 光学清晰版 */
  variant?: 'full' | 'compact';
  /** 严格隔离 <defs> ID 前缀，防止开屏 DOM 销毁或同页多实例互相污染 */
  idPrefix?: string;
}

/**
 * Folio 旗舰级 512×512 立体双层折角书页图标（零第三方商标 / 零四角星）：
 * ① 底层陪衬书页：微倾 -5.5° 深邃蓝翠冷色渐变 + 扩散底层投影；
 * ② 主体前景书页：超椭圆感圆润边角 + 线性与径向光斑丝滑融合四色光谱；
 * ③ 右上角立体翻折页：微弧度折角 + 逼真模糊贴合阴影（AO）+ 高光折痕棱线；
 * ④ 玻璃质地内高光（Inner Rim Highlight）与斜向玻璃反光；
 * ⑤ 极其克制的纸面呼吸柔光层次（不堆砌杂乱线条或小字）。
 */
export function FolioLogo({
  className = 'h-8 w-8',
  variant = 'full',
  idPrefix = 'folio-logo',
}: FolioLogoProps) {
  const reactUid = useId().replace(/:/g, '');
  const p = `${idPrefix}-${reactUid}`;
  const isCompact = variant === 'compact';

  const backGradId = `${p}-back`;
  const backRimId = `${p}-back-rim`;
  const frontBaseId = `${p}-front-base`;
  const glowBlueId = `${p}-glow-blue`;
  const glowGreenId = `${p}-glow-green`;
  const glowGoldId = `${p}-glow-gold`;
  const glowCoralId = `${p}-glow-coral`;
  const breathGlowId = `${p}-breath`;
  const sheenId = `${p}-sheen`;
  const rimId = `${p}-rim`;
  const foldAoId = `${p}-fold-ao`;
  const foldGradId = `${p}-fold`;
  const foldRimId = `${p}-fold-rim`;
  const clipFrontId = `${p}-clip`;
  const shadowMainId = `${p}-shadow-main`;
  const shadowBackId = `${p}-shadow-back`;
  const blurAoId = `${p}-blur-ao`;

  // 平滑超椭圆感前景书页路径（右上预留折角微弧空间）
  const frontPath =
    'M184 82 C136 82 114 104 114 152 L114 374 C114 422 136 446 184 446 L342 446 C390 446 414 422 414 374 L414 198 C414 185 409 173 400 164 L330 94 C321 86 310 82 298 82 Z';

  // 带精致微弧度的右上角立体翻折页
  const foldPath =
    'M300 82 C311 82 321 86 329 94 L400 165 C408 173 414 184 414 195 C402 183 386 179 368 179 L340 179 C316 179 304 166 304 142 L304 116 C304 101 302 91 300 82 Z';

  // 折角下方贴合阴影形状
  const foldAoPath =
    'M296 86 L414 202 L414 246 C380 232 346 218 320 198 C294 178 286 148 284 106 Z';

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 512 512"
      shapeRendering="geometricPrecision"
      className={className}
      role="img"
      aria-label="Folio"
    >
      <defs>
        {/* ① 底层陪衬书页：深邃通透蓝翠冷色渐变 */}
        <linearGradient id={backGradId} x1="70" y1="74" x2="360" y2="430" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#174EA6" />
          <stop offset="52%" stopColor="#1A73E8" />
          <stop offset="100%" stopColor="#1E8E3E" />
        </linearGradient>
        <linearGradient id={backRimId} x1="76" y1="72" x2="340" y2="396" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.42" />
          <stop offset="50%" stopColor="#A8C7FA" stopOpacity="0.18" />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
        </linearGradient>

        {/* ② 主体前景书页：四色多点复合融光渐变 */}
        <linearGradient id={frontBaseId} x1="114" y1="82" x2="414" y2="446" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#4285F4" />
          <stop offset="52%" stopColor="#34A853" />
          <stop offset="100%" stopColor="#26926F" />
        </linearGradient>
        <radialGradient id={glowBlueId} cx="150" cy="138" r="240" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#5C9DFF" stopOpacity="0.95" />
          <stop offset="48%" stopColor="#4285F4" stopOpacity="0.65" />
          <stop offset="100%" stopColor="#4285F4" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={glowCoralId} cx="352" cy="148" r="210" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#EA4335" stopOpacity="0.92" />
          <stop offset="45%" stopColor="#F06A5B" stopOpacity="0.42" />
          <stop offset="100%" stopColor="#EA4335" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={glowGoldId} cx="348" cy="272" r="220" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FBBC04" stopOpacity="0.88" />
          <stop offset="46%" stopColor="#FDD663" stopOpacity="0.34" />
          <stop offset="100%" stopColor="#FBBC04" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={glowGreenId} cx="182" cy="404" r="245" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#34A853" stopOpacity="0.95" />
          <stop offset="52%" stopColor="#48C068" stopOpacity="0.45" />
          <stop offset="100%" stopColor="#34A853" stopOpacity="0" />
        </radialGradient>

        {/* ⑤ 克制的内部呼吸柔光晕 */}
        <radialGradient id={breathGlowId} cx="242" cy="306" r="146" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity={isCompact ? '0.22' : '0.28'} />
          <stop offset="58%" stopColor="#FFFFFF" stopOpacity="0.06" />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
        </radialGradient>

        {/* ④ 斜向玻璃反光与极细内高光棱边 */}
        <linearGradient id={sheenId} x1="114" y1="82" x2="368" y2="338" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.34" />
          <stop offset="30%" stopColor="#FFFFFF" stopOpacity="0.1" />
          <stop offset="56%" stopColor="#FFFFFF" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={rimId} x1="114" y1="82" x2="414" y2="446" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity={isCompact ? '0.7' : '0.62'} />
          <stop offset="40%" stopColor="#FFFFFF" stopOpacity="0.22" />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0.12" />
        </linearGradient>

        {/* ③ 折角贴合阴影与折角高光面 */}
        <linearGradient id={foldAoId} x1="308" y1="158" x2="380" y2="232" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#0A1E3D" stopOpacity="0.4" />
          <stop offset="52%" stopColor="#0A1E3D" stopOpacity="0.18" />
          <stop offset="100%" stopColor="#0A1E3D" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={foldGradId} x1="302" y1="90" x2="404" y2="188" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFF6C4" />
          <stop offset="44%" stopColor="#FBBC04" />
          <stop offset="86%" stopColor="#F26D4B" />
          <stop offset="100%" stopColor="#EA4335" />
        </linearGradient>
        <linearGradient id={foldRimId} x1="302" y1="84" x2="408" y2="188" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.88" />
          <stop offset="55%" stopColor="#FFEFA8" stopOpacity="0.56" />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0.22" />
        </linearGradient>

        <clipPath id={clipFrontId}>
          <path d={frontPath} />
        </clipPath>

        {!isCompact && (
          <>
            <filter id={shadowBackId} x="-28%" y="-24%" width="158%" height="158%">
              <feDropShadow dx="-4" dy="14" stdDeviation="16" floodColor="#0B2247" floodOpacity="0.22" />
            </filter>
            <filter id={shadowMainId} x="-26%" y="-22%" width="154%" height="154%">
              <feDropShadow dx="0" dy="18" stdDeviation="20" floodColor="#0F274D" floodOpacity="0.24" />
            </filter>
            <filter id={blurAoId} x="-40%" y="-40%" width="180%" height="180%">
              <feGaussianBlur stdDeviation="11" />
            </filter>
          </>
        )}
      </defs>

      {/* ① 底层陪衬书页 */}
      <g
        transform="rotate(-5.5 224 268)"
        filter={!isCompact ? `url(#${shadowBackId})` : undefined}
      >
        <path
          d="M148 92 C104 92 84 112 84 156 L84 366 C84 410 104 432 148 432 L292 432 C336 432 356 410 356 366 L356 156 C356 112 336 92 292 92 Z"
          fill={`url(#${backGradId})`}
        />
        <path
          d="M148 94 C106 94 86 113 86 156 L86 366 C86 408 106 430 148 430 L292 430 C334 430 354 408 354 366 L354 156 C354 113 334 94 292 94 Z"
          fill="none"
          stroke={`url(#${backRimId})`}
          strokeWidth={isCompact ? '6' : '3'}
        />
      </g>

      {/* ② 主体前景书页（复合融光） */}
      <g filter={!isCompact ? `url(#${shadowMainId})` : undefined}>
        <g clipPath={`url(#${clipFrontId})`}>
          <path d={frontPath} fill={`url(#${frontBaseId})`} />
          <rect x="114" y="82" width="300" height="364" fill={`url(#${glowBlueId})`} />
          <rect x="114" y="82" width="300" height="364" fill={`url(#${glowCoralId})`} />
          <rect x="114" y="82" width="300" height="364" fill={`url(#${glowGoldId})`} />
          <rect x="114" y="82" width="300" height="364" fill={`url(#${glowGreenId})`} />

          {/* ⑤ 极其克制的纸面内部柔光留白层次 */}
          <rect x="114" y="82" width="300" height="364" fill={`url(#${breathGlowId})`} />

          {/* ④ 轻盈斜向玻璃反光 */}
          <path d="M114 82 H324 L414 174 V268 L114 398 Z" fill={`url(#${sheenId})`} />

          {/* ③ 折角下方逼真柔和贴合阴影（AO） */}
          <path
            d={foldAoPath}
            fill={`url(#${foldAoId})`}
            filter={!isCompact ? `url(#${blurAoId})` : undefined}
          />
        </g>

        {/* ④ 极细半透明渐变白边内高光（Inner Rim Highlight） */}
        <path
          d={frontPath}
          fill="none"
          stroke={`url(#${rimId})`}
          strokeWidth={isCompact ? '7' : '3.2'}
        />

        {/* ③ 右上角立体翻折页 + 折痕细腻高光棱线 */}
        <path d={foldPath} fill={`url(#${foldGradId})`} />
        <path
          d={foldPath}
          fill="none"
          stroke={`url(#${foldRimId})`}
          strokeWidth={isCompact ? '6' : '3'}
          strokeLinejoin="round"
        />
      </g>
    </svg>
  );
}
