/**
 * Crisp inline vector SVG flags for countries and US territories.
 * Zero external image requests; renders reliably on every OS/browser.
 */

function getFlagInnerSvg(key: string): string {
  switch (key) {
    case 'US':
      return `<rect width="24" height="16" fill="#B22234"/><rect y="1.23" width="24" height="1.23" fill="#FFF"/><rect y="3.69" width="24" height="1.23" fill="#FFF"/><rect y="6.15" width="24" height="1.23" fill="#FFF"/><rect y="8.62" width="24" height="1.23" fill="#FFF"/><rect y="11.08" width="24" height="1.23" fill="#FFF"/><rect y="13.54" width="24" height="1.23" fill="#FFF"/><rect width="10.2" height="8.62" fill="#3C3B6E"/><g fill="#FFF"><circle cx="2" cy="2" r="0.6"/><circle cx="5" cy="2" r="0.6"/><circle cx="8" cy="2" r="0.6"/><circle cx="3.5" cy="4.3" r="0.6"/><circle cx="6.5" cy="4.3" r="0.6"/><circle cx="2" cy="6.6" r="0.6"/><circle cx="5" cy="6.6" r="0.6"/><circle cx="8" cy="6.6" r="0.6"/></g>`;
    case 'US-PR':
      return `<rect width="24" height="16" fill="#ED0000"/><rect y="3.2" width="24" height="3.2" fill="#FFF"/><rect y="9.6" width="24" height="3.2" fill="#FFF"/><polygon points="0,0 11.5,8 0,16" fill="#0050F0"/><polygon points="4.1,5.6 4.7,7.3 6.5,7.3 5.0,8.3 5.6,10.0 4.1,9.0 2.6,10.0 3.2,8.3 1.7,7.3 3.5,7.3" fill="#FFF"/>`;
    case 'US-VI':
      return `<rect width="24" height="16" fill="#FFF"/><path d="M12 3.2 L14.8 5.2 L13.8 11.2 L12 12.6 L10.2 11.2 L9.2 5.2 Z" fill="#FCD116"/><path d="M8.5 6.4 L15.5 6.4 L14.4 9.5 L9.6 9.5 Z" fill="#0038A8"/><rect x="10.8" y="6.8" width="2.4" height="2.6" fill="#CE1126"/><rect x="4" y="5.5" width="1.6" height="5" fill="#0038A8"/><rect x="18.4" y="5.5" width="1.6" height="5" fill="#0038A8"/>`;
    case 'CA':
      return `<rect width="24" height="16" fill="#FFF"/><rect width="6" height="16" fill="#D80621"/><rect x="18" width="6" height="16" fill="#D80621"/><path d="M12 3.0 L13.1 6.0 L15.1 5.3 L14.4 7.7 L16.2 8.2 L14.7 9.6 L15.1 10.9 L12.6 10.6 L12.6 13.1 L11.4 13.1 L11.4 10.6 L8.9 10.9 L9.3 9.6 L7.8 8.2 L9.6 7.7 L8.9 5.3 L10.9 6.0 Z" fill="#D80621"/>`;
    case 'GB':
      return `<rect width="24" height="16" fill="#012169"/><path d="M0,0 L24,16 M24,0 L0,16" stroke="#FFF" stroke-width="3.2"/><path d="M0,0 L24,16 M24,0 L0,16" stroke="#C8102E" stroke-width="1.4"/><path d="M12,0 V16 M0,8 H24" stroke="#FFF" stroke-width="4.4"/><path d="M12,0 V16 M0,8 H24" stroke="#C8102E" stroke-width="2.4"/>`;
    case 'IE':
      return `<rect width="8" height="16" fill="#169B62"/><rect x="8" width="8" height="16" fill="#FFF"/><rect x="16" width="8" height="16" fill="#FF883E"/>`;
    case 'FI':
      return `<rect width="24" height="16" fill="#FFF"/><rect x="6.5" width="3.6" height="16" fill="#003580"/><rect y="6.2" width="24" height="3.6" fill="#003580"/>`;
    case 'NL':
      return `<rect width="24" height="5.33" fill="#AE1C28"/><rect y="5.33" width="24" height="5.34" fill="#FFF"/><rect y="10.67" width="24" height="5.33" fill="#21468B"/>`;
    case 'PL':
      return `<rect width="24" height="8" fill="#FFF"/><rect y="8" width="24" height="8" fill="#DC143C"/>`;
    case 'RO':
      return `<rect width="8" height="16" fill="#002B7F"/><rect x="8" width="8" height="16" fill="#FCD116"/><rect x="16" width="8" height="16" fill="#CE1126"/>`;
    case 'AU':
      return `<rect width="24" height="16" fill="#00008B"/><rect width="12" height="8" fill="#012169"/><path d="M0,0 L12,8 M12,0 L0,8" stroke="#FFF" stroke-width="1.5"/><path d="M0,0 L12,8 M12,0 L0,8" stroke="#C8102E" stroke-width="0.7"/><path d="M6,0 V8 M0,4 H12" stroke="#FFF" stroke-width="2.1"/><path d="M6,0 V8 M0,4 H12" stroke="#C8102E" stroke-width="1.1"/><circle cx="6" cy="12" r="1.4" fill="#FFF"/><circle cx="18" cy="4.2" r="0.85" fill="#FFF"/><circle cx="16.2" cy="7.5" r="0.8" fill="#FFF"/><circle cx="20.4" cy="7.0" r="0.8" fill="#FFF"/><circle cx="18.2" cy="12.2" r="0.9" fill="#FFF"/>`;
    case 'NZ':
      return `<rect width="24" height="16" fill="#00247D"/><rect width="12" height="8" fill="#012169"/><path d="M0,0 L12,8 M12,0 L0,8" stroke="#FFF" stroke-width="1.5"/><path d="M6,0 V8 M0,4 H12" stroke="#FFF" stroke-width="2.1"/><path d="M6,0 V8 M0,4 H12" stroke="#CC142B" stroke-width="1.1"/><circle cx="18" cy="4" r="1.0" fill="#CC142B" stroke="#FFF" stroke-width="0.4"/><circle cx="16" cy="7.5" r="0.9" fill="#CC142B" stroke="#FFF" stroke-width="0.4"/><circle cx="20.2" cy="7" r="0.9" fill="#CC142B" stroke="#FFF" stroke-width="0.4"/><circle cx="18" cy="12" r="1.1" fill="#CC142B" stroke="#FFF" stroke-width="0.4"/>`;
    case 'BR':
      return `<rect width="24" height="16" fill="#009B3A"/><polygon points="12,1.8 21.8,8 12,14.2 2.2,8" fill="#FEDF00"/><circle cx="12" cy="8" r="3.4" fill="#002776"/><path d="M8.8,7.4 Q12,6.4 15.2,8.4" fill="none" stroke="#FFF" stroke-width="0.85"/>`;
    case 'AR':
      return `<rect width="24" height="5.33" fill="#74ACDF"/><rect y="5.33" width="24" height="5.34" fill="#FFF"/><rect y="10.67" width="24" height="5.33" fill="#74ACDF"/><circle cx="12" cy="8" r="1.75" fill="#F6B40E" stroke="#85340A" stroke-width="0.3"/>`;
    case 'JP':
      return `<rect width="24" height="16" fill="#FFF"/><circle cx="12" cy="8" r="4.8" fill="#BC002D"/>`;
    default:
      return `<rect width="24" height="16" fill="#334155"/><circle cx="12" cy="8" r="4" fill="none" stroke="#94A3B8" stroke-width="1.2"/>`;
  }
}

export function resolveFlagKey(country: string, region?: string | null): string {
  if (region === 'US-PR') return 'US-PR';
  if (region === 'US-VI') return 'US-VI';
  return country.toUpperCase();
}

/**
 * Returns a crisp inline SVG string for Leaflet divIcon markers (static trusted SVG paths only).
 */
export function getFlagSvgHtml(
  country: string,
  region?: string | null,
  width = 16,
  height = 11
): string {
  const key = resolveFlagKey(country, region);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 16" width="${width}" height="${height}" class="map-flag-svg" aria-hidden="true">${getFlagInnerSvg(key)}</svg>`;
}

function FlagSvgBody({ flagKey }: { flagKey: string }) {
  switch (flagKey) {
    case 'US':
      return (
        <>
          <rect width="24" height="16" fill="#B22234" />
          <rect y="1.23" width="24" height="1.23" fill="#FFFFFF" />
          <rect y="3.69" width="24" height="1.23" fill="#FFFFFF" />
          <rect y="6.15" width="24" height="1.23" fill="#FFFFFF" />
          <rect y="8.62" width="24" height="1.23" fill="#FFFFFF" />
          <rect y="11.08" width="24" height="1.23" fill="#FFFFFF" />
          <rect y="13.54" width="24" height="1.23" fill="#FFFFFF" />
          <rect width="10.2" height="8.62" fill="#3C3B6E" />
          <g fill="#FFFFFF">
            <circle cx="2" cy="2" r="0.6" />
            <circle cx="5" cy="2" r="0.6" />
            <circle cx="8" cy="2" r="0.6" />
            <circle cx="3.5" cy="4.3" r="0.6" />
            <circle cx="6.5" cy="4.3" r="0.6" />
            <circle cx="2" cy="6.6" r="0.6" />
            <circle cx="5" cy="6.6" r="0.6" />
            <circle cx="8" cy="6.6" r="0.6" />
          </g>
        </>
      );
    case 'US-PR':
      return (
        <>
          <rect width="24" height="16" fill="#ED0000" />
          <rect y="3.2" width="24" height="3.2" fill="#FFFFFF" />
          <rect y="9.6" width="24" height="3.2" fill="#FFFFFF" />
          <polygon points="0,0 11.5,8 0,16" fill="#0050F0" />
          <polygon
            points="4.1,5.6 4.7,7.3 6.5,7.3 5.0,8.3 5.6,10.0 4.1,9.0 2.6,10.0 3.2,8.3 1.7,7.3 3.5,7.3"
            fill="#FFFFFF"
          />
        </>
      );
    case 'US-VI':
      return (
        <>
          <rect width="24" height="16" fill="#FFFFFF" />
          <path d="M12 3.2 L14.8 5.2 L13.8 11.2 L12 12.6 L10.2 11.2 L9.2 5.2 Z" fill="#FCD116" />
          <path d="M8.5 6.4 L15.5 6.4 L14.4 9.5 L9.6 9.5 Z" fill="#0038A8" />
          <rect x="10.8" y="6.8" width="2.4" height="2.6" fill="#CE1126" />
          <rect x="4" y="5.5" width="1.6" height="5" fill="#0038A8" />
          <rect x="18.4" y="5.5" width="1.6" height="5" fill="#0038A8" />
        </>
      );
    case 'CA':
      return (
        <>
          <rect width="24" height="16" fill="#FFFFFF" />
          <rect width="6" height="16" fill="#D80621" />
          <rect x="18" width="6" height="16" fill="#D80621" />
          <path
            d="M12 3.0 L13.1 6.0 L15.1 5.3 L14.4 7.7 L16.2 8.2 L14.7 9.6 L15.1 10.9 L12.6 10.6 L12.6 13.1 L11.4 13.1 L11.4 10.6 L8.9 10.9 L9.3 9.6 L7.8 8.2 L9.6 7.7 L8.9 5.3 L10.9 6.0 Z"
            fill="#D80621"
          />
        </>
      );
    case 'GB':
      return (
        <>
          <rect width="24" height="16" fill="#012169" />
          <path d="M0,0 L24,16 M24,0 L0,16" stroke="#FFFFFF" strokeWidth="3.2" />
          <path d="M0,0 L24,16 M24,0 L0,16" stroke="#C8102E" strokeWidth="1.4" />
          <path d="M12,0 V16 M0,8 H24" stroke="#FFFFFF" strokeWidth="4.4" />
          <path d="M12,0 V16 M0,8 H24" stroke="#C8102E" strokeWidth="2.4" />
        </>
      );
    case 'IE':
      return (
        <>
          <rect width="8" height="16" fill="#169B62" />
          <rect x="8" width="8" height="16" fill="#FFFFFF" />
          <rect x="16" width="8" height="16" fill="#FF883E" />
        </>
      );
    case 'FI':
      return (
        <>
          <rect width="24" height="16" fill="#FFFFFF" />
          <rect x="6.5" width="3.6" height="16" fill="#003580" />
          <rect y="6.2" width="24" height="3.6" fill="#003580" />
        </>
      );
    case 'NL':
      return (
        <>
          <rect width="24" height="5.33" fill="#AE1C28" />
          <rect y="5.33" width="24" height="5.34" fill="#FFFFFF" />
          <rect y="10.67" width="24" height="5.33" fill="#21468B" />
        </>
      );
    case 'PL':
      return (
        <>
          <rect width="24" height="8" fill="#FFFFFF" />
          <rect y="8" width="24" height="8" fill="#DC143C" />
        </>
      );
    case 'RO':
      return (
        <>
          <rect width="8" height="16" fill="#002B7F" />
          <rect x="8" width="8" height="16" fill="#FCD116" />
          <rect x="16" width="8" height="16" fill="#CE1126" />
        </>
      );
    case 'AU':
      return (
        <>
          <rect width="24" height="16" fill="#00008B" />
          <rect width="12" height="8" fill="#012169" />
          <path d="M0,0 L12,8 M12,0 L0,8" stroke="#FFFFFF" strokeWidth="1.5" />
          <path d="M0,0 L12,8 M12,0 L0,8" stroke="#C8102E" strokeWidth="0.7" />
          <path d="M6,0 V8 M0,4 H12" stroke="#FFFFFF" strokeWidth="2.1" />
          <path d="M6,0 V8 M0,4 H12" stroke="#C8102E" strokeWidth="1.1" />
          <circle cx="6" cy="12" r="1.4" fill="#FFFFFF" />
          <circle cx="18" cy="4.2" r="0.85" fill="#FFFFFF" />
          <circle cx="16.2" cy="7.5" r="0.8" fill="#FFFFFF" />
          <circle cx="20.4" cy="7.0" r="0.8" fill="#FFFFFF" />
          <circle cx="18.2" cy="12.2" r="0.9" fill="#FFFFFF" />
        </>
      );
    case 'NZ':
      return (
        <>
          <rect width="24" height="16" fill="#00247D" />
          <rect width="12" height="8" fill="#012169" />
          <path d="M0,0 L12,8 M12,0 L0,8" stroke="#FFFFFF" strokeWidth="1.5" />
          <path d="M6,0 V8 M0,4 H12" stroke="#FFFFFF" strokeWidth="2.1" />
          <path d="M6,0 V8 M0,4 H12" stroke="#CC142B" strokeWidth="1.1" />
          <circle cx="18" cy="4" r="1.0" fill="#CC142B" stroke="#FFFFFF" strokeWidth="0.4" />
          <circle cx="16" cy="7.5" r="0.9" fill="#CC142B" stroke="#FFFFFF" strokeWidth="0.4" />
          <circle cx="20.2" cy="7" r="0.9" fill="#CC142B" stroke="#FFFFFF" strokeWidth="0.4" />
          <circle cx="18" cy="12" r="1.1" fill="#CC142B" stroke="#FFFFFF" strokeWidth="0.4" />
        </>
      );
    case 'BR':
      return (
        <>
          <rect width="24" height="16" fill="#009B3A" />
          <polygon points="12,1.8 21.8,8 12,14.2 2.2,8" fill="#FEDF00" />
          <circle cx="12" cy="8" r="3.4" fill="#002776" />
          <path d="M8.8,7.4 Q12,6.4 15.2,8.4" fill="none" stroke="#FFFFFF" strokeWidth="0.85" />
        </>
      );
    case 'AR':
      return (
        <>
          <rect width="24" height="5.33" fill="#74ACDF" />
          <rect y="5.33" width="24" height="5.34" fill="#FFFFFF" />
          <rect y="10.67" width="24" height="5.33" fill="#74ACDF" />
          <circle cx="12" cy="8" r="1.75" fill="#F6B40E" stroke="#85340A" strokeWidth="0.3" />
        </>
      );
    case 'JP':
      return (
        <>
          <rect width="24" height="16" fill="#FFFFFF" />
          <circle cx="12" cy="8" r="4.8" fill="#BC002D" />
        </>
      );
    default:
      return (
        <>
          <rect width="24" height="16" fill="#334155" />
          <circle cx="12" cy="8" r="4" fill="none" stroke="#94A3B8" strokeWidth="1.2" />
        </>
      );
  }
}

interface CountryFlagProps {
  country: string;
  region?: string | null;
  size?: 'xs' | 'sm' | 'md';
  className?: string;
}

const SIZE_DIMS = {
  xs: { w: 14, h: 10 },
  sm: { w: 16, h: 11 },
  md: { w: 20, h: 14 },
};

export function CountryFlag({
  country,
  region,
  size = 'sm',
  className = '',
}: CountryFlagProps) {
  const key = resolveFlagKey(country, region);
  const { w, h } = SIZE_DIMS[size];

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 16"
      width={w}
      height={h}
      className={`inline-block shrink-0 rounded-[2px] ring-1 ring-white/15 ${className}`}
      aria-hidden="true"
    >
      <FlagSvgBody flagKey={key} />
    </svg>
  );
}
