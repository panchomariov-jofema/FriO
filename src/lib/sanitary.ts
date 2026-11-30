import { chambersConfig } from './chambers-config';
import type { ChamberLot, OtherFruitReception, PackagingReception, OtherClient } from './types';
import { isPackaging } from './clients';

export interface ChamberSanitaryStatus {
  hasFruit: boolean;
  hasPackaging: boolean;
  fruitCount: number;
  packagingCount: number;
  fruitClients: string[];
  packagingClients: string[];
}

/**
 * Calcula de forma unificada el estado sanitario de segregación de cada cámara frigorífica:
 * - hasFruit: contiene fruta fresca activa (Cereza de exportadora o fruta de socios comerciales como Olmué, Ruperto Pacheco, etc.).
 * - hasPackaging: contiene embalajes o insumos activos (Vitafoods, Hortifeeds, embalaje genérico, Agr. Cato, etc.).
 */
export function computeChamberSanitaryMap(
  allChamberLots?: ChamberLot[] | null,
  allOtherFruitReceptions?: OtherFruitReception[] | null,
  packagingReceptions?: PackagingReception[] | null,
  otherClients?: OtherClient[] | null
): Map<string, ChamberSanitaryStatus> {
  const map = new Map<string, ChamberSanitaryStatus>();

  // Inicializar todas las cámaras conocidas
  Object.keys(chambersConfig).forEach(chId => {
    map.set(chId, {
      hasFruit: false,
      hasPackaging: false,
      fruitCount: 0,
      packagingCount: 0,
      fruitClients: [],
      packagingClients: []
    });
  });

  const getOrCreate = (chamberId: string): ChamberSanitaryStatus => {
    let entry = map.get(chamberId);
    if (!entry) {
      entry = {
        hasFruit: false,
        hasPackaging: false,
        fruitCount: 0,
        packagingCount: 0,
        fruitClients: [],
        packagingClients: []
      };
      map.set(chamberId, entry);
    }
    return entry;
  };

  // 1. Lotes de Cereza (ChamberLot): SIEMPRE son Fruta
  (allChamberLots || []).forEach(lot => {
    if (lot.status === 'Almacenado' && lot.chamberId && (lot.binCount || 0) > 0) {
      const entry = getOrCreate(lot.chamberId);
      entry.hasFruit = true;
      entry.fruitCount += lot.binCount;
      const exporterName = lot.exporterId || 'Cereza';
      if (!entry.fruitClients.includes(exporterName)) {
        entry.fruitClients.push(exporterName);
      }
    }
  });

  // 2. Recepciones de Socios Comerciales y Otros (OtherFruitReception)
  (allOtherFruitReceptions || []).forEach(reception => {
    const clientMeta = otherClients?.find(
      c => c.clientId === reception.clientId || c.id === reception.clientId || c.name === reception.clientName
    );
    const clientType = clientMeta?.type?.toLowerCase();

    // Determinar si el cliente / recepción es Embalaje o Fruta
    const isPkg = clientType === 'embalaje' || isPackaging(reception);
    const clientLabel = (reception.clientName || 'Cliente').trim();

    (reception.items || []).forEach(item => {
      const loc = item.storageLocation;
      if (item.status === 'Almacenado' && loc?.chamberId && (item.quantity || 0) > 0) {
        const entry = getOrCreate(loc.chamberId);
        if (isPkg) {
          entry.hasPackaging = true;
          entry.packagingCount += item.quantity;
          if (!entry.packagingClients.includes(clientLabel)) {
            entry.packagingClients.push(clientLabel);
          }
        } else {
          entry.hasFruit = true;
          entry.fruitCount += item.quantity;
          if (!entry.fruitClients.includes(clientLabel)) {
            entry.fruitClients.push(clientLabel);
          }
        }
      }
    });
  });

  // 3. Recepciones directas de embalaje (PackagingReception)
  (packagingReceptions || []).forEach(reception => {
    const clientLabel = (reception.clientName || 'Embalaje').trim();
    (reception.items || []).forEach(item => {
      const loc = item.storageLocation as any;
      if (item.status === 'Almacenado' && loc?.chamberId && (item.palletCount || 0) > 0) {
        const entry = getOrCreate(loc.chamberId);
        entry.hasPackaging = true;
        entry.packagingCount += item.palletCount;
        if (!entry.packagingClients.includes(clientLabel)) {
          entry.packagingClients.push(clientLabel);
        }
      }
    });
  });

  return map;
}

export type SanitaryReason = 'Incompatible (Tiene Fruta)' | 'Incompatible (Tiene Embalaje)';

export interface SanitaryCheckResult {
  compatible: boolean;
  isIncompatible: boolean;
  reason?: SanitaryReason;
  hasFruit: boolean;
  hasPackaging: boolean;
}

/**
 * Valida la regla de inocuidad alimentaria en AMBOS SENTIDOS:
 * - Embalajes NO pueden almacenarse en una cámara que contiene fruta.
 * - Fruta NO puede almacenarse en una cámara que contiene embalajes.
 */
export function checkSanitaryCompatibility(
  chamberId: string,
  targetType: 'fruit' | 'packaging',
  sanitaryMap: Map<string, ChamberSanitaryStatus>
): SanitaryCheckResult {
  const status = sanitaryMap.get(chamberId) || {
    hasFruit: false,
    hasPackaging: false,
    fruitCount: 0,
    packagingCount: 0,
    fruitClients: [],
    packagingClients: []
  };

  if (targetType === 'packaging') {
    if (status.hasFruit) {
      return {
        compatible: false,
        isIncompatible: true,
        reason: 'Incompatible (Tiene Fruta)',
        hasFruit: true,
        hasPackaging: status.hasPackaging
      };
    }
  } else {
    // targetType === 'fruit'
    if (status.hasPackaging) {
      return {
        compatible: false,
        isIncompatible: true,
        reason: 'Incompatible (Tiene Embalaje)',
        hasFruit: status.hasFruit,
        hasPackaging: true
      };
    }
  }

  return {
    compatible: true,
    isIncompatible: false,
    hasFruit: status.hasFruit,
    hasPackaging: status.hasPackaging
  };
}
