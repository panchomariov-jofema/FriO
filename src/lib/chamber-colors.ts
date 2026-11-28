export type OtherClientColorMode = 'lote' | 'variedad' | 'cliente';

export const OTHER_CLIENT_COLOR_MODES: ReadonlyArray<{ value: OtherClientColorMode; label: string }> = [
  { value: 'lote', label: 'Lote' },
  { value: 'variedad', label: 'Variedad' },
  { value: 'cliente', label: 'Cliente' },
];

export const OTHER_CLIENT_PALETTE: ReadonlyArray<string> = [
  'hsl(210, 82%, 50%)',
  'hsl(152, 68%, 42%)',
  'hsl(24, 92%, 52%)',
  'hsl(276, 68%, 54%)',
  'hsl(344, 82%, 54%)',
  'hsl(186, 78%, 40%)',
  'hsl(44, 95%, 46%)',
  'hsl(92, 62%, 44%)',
  'hsl(238, 72%, 58%)',
  'hsl(12, 84%, 52%)',
  'hsl(168, 74%, 38%)',
  'hsl(312, 68%, 50%)',
  'hsl(198, 86%, 46%)',
  'hsl(64, 72%, 42%)',
  'hsl(260, 62%, 56%)',
  'hsl(356, 76%, 48%)',
];

function djb2Hash(str: string): number {
  let hash = 5381;
  for (let i = 0; i < str.length; i++) {
    hash = (hash * 33) ^ str.charCodeAt(i);
  }
  return hash >>> 0;
}

/**
 * Genera un color HSL determinista para una clave fuera de la paleta fija.
 */
export function getOtherClientFallbackColor(key: string): string {
  const hash = djb2Hash(key);
  const hue = Math.round((hash * 137.507764) % 360);
  const sat = 74 + (hash % 3) * 6;
  const light = 44 + (Math.floor(hash / 3) % 3) * 4;
  return `hsl(${hue}, ${sat}%, ${light}%)`;
}

/**
 * Asigna colores deterministas y sin colisiones a un conjunto de claves dentro de una cámara.
 */
export function buildOtherClientColorMap(keys: string[]): Map<string, string> {
  const uniqueKeys = Array.from(new Set(keys)).sort((a, b) =>
    a.localeCompare(b, 'es', { numeric: true })
  );

  const colorMap = new Map<string, string>();
  uniqueKeys.forEach((key, idx) => {
    if (idx < OTHER_CLIENT_PALETTE.length) {
      colorMap.set(key, OTHER_CLIENT_PALETTE[idx]);
    } else {
      const hue = Math.round(((idx + 1) * 137.507764) % 360);
      const sat = 74 + (idx % 3) * 6;
      const light = 44 + (Math.floor(idx / 3) % 3) * 4;
      colorMap.set(key, `hsl(${hue}, ${sat}%, ${light}%)`);
    }
  });

  return colorMap;
}
