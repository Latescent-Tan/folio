import { memo, useEffect, useState } from 'react';
import { makeLensMap } from '../theme/lens';

// Filter only the little moving window. WebKit can accept filter URLs in
// backdrop-filter without actually rendering them on the page behind it.
export const LiquidOptics = memo(function LiquidOptics() {
  const [maps, setMaps] = useState<{ dock: string; sample: string }>();
  useEffect(() => {
    if (typeof SVGFEDisplacementMapElement === 'undefined') return;
    try {
      const dock = makeLensMap(290, 196);
      const sample = makeLensMap(342, 177);
      if (dock && sample) setMaps({ dock, sample });
    } catch {
      // The magnifying window still works when canvas export is restricted.
    }
  }, []);

  if (!maps) return null;
  return (
    <svg aria-hidden="true" focusable="false" width="0" height="0" className="absolute pointer-events-none">
      <defs>
        {(['dock', 'sample'] as const).map(name => (
          <filter key={name} id={`folio-${name}-optics`} x="0%" y="0%" width="100%" height="100%"
            colorInterpolationFilters="sRGB">
            <feImage xlinkHref={maps[name]} x="0%" y="0%" width="100%" height="100%"
              preserveAspectRatio="none" result="lens" />
            {name === 'dock' ? (
              <feDisplacementMap in="SourceGraphic" in2="lens" scale="6.5" xChannelSelector="R" yChannelSelector="G" />
            ) : (
              <>
                <feDisplacementMap in="SourceGraphic" in2="lens" scale="12" xChannelSelector="R" yChannelSelector="G" result="long" />
                <feColorMatrix in="long" values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0" result="red" />
                <feDisplacementMap in="SourceGraphic" in2="lens" scale="17" xChannelSelector="R" yChannelSelector="G" result="mid" />
                <feColorMatrix in="mid" values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0" result="green" />
                <feDisplacementMap in="SourceGraphic" in2="lens" scale="22" xChannelSelector="R" yChannelSelector="G" result="short" />
                <feColorMatrix in="short" values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0" result="blue" />
                <feBlend mode="screen" in="red" in2="green" result="rg" />
                <feBlend mode="screen" in="rg" in2="blue" />
              </>
            )}
          </filter>
        ))}
      </defs>
    </svg>
  );
});
