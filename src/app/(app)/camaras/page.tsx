// REGLA DE ORO ESTRUCTURAL: El layout visual (grid) es ESTÁTICO y la lógica de búsqueda (serpiente) está en una función de cálculo separada. NO MEZCLAR. NO ALTERAR EL LAYOUT VISUAL.

'use client';

import * as React from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useFirestoreCollection } from '@/hooks/use-firestore-collection';
import type { ChamberLot, Exporter, OtherFruitReception, StoredItem, ChamberTemperature, ClientStorageConfig, OtherClient } from '@/lib/types';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { StoreInChamberDialog } from '@/components/hidrocooler/StoreInChamberDialog';
import { collection, doc, setDoc, writeBatch, getDocs, updateDoc, getDoc, serverTimestamp, query, orderBy, limit, onSnapshot, where, getCountFromServer, Timestamp } from 'firebase/firestore';
import { useFirestore, useCollection, useMemoFirebase, useUser } from '@/firebase';
import { useToast } from '@/hooks/use-toast';
import { errorEmitter } from '@/firebase/error-emitter';
import { FirestorePermissionError } from '@/firebase/errors';
import { chambersConfig, getAllowedComodinCols } from '@/lib/chambers-config';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn, getSortedCoordinates, getEffectiveChamberConfig, safeToDate, safeToMillis, safeStringCompare, safeFormatDate, safeFormatQuantity, formatLocaleDate, formatLocaleDateString } from '@/lib/utils';
import { Progress } from '@/components/ui/progress';
import { RelocateLotDialog } from '@/components/camaras/RelocateLotDialog';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/components/ui/alert-dialog';
import { Trash2, Upload, Loader2, Pencil } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ExternalReceptionUploader } from '@/components/hidrocooler/ExternalReceptionUploader';
import { ChamberTemperatureInput } from '@/components/camaras/ChamberTemperatureInput';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { mockStoredItems } from '@/lib/mock-chamber5';

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Input } from '@/components/ui/input';
import * as XLSX from 'xlsx';
import { parseTemperatureExcel } from '@/lib/fall-creek-utils';
import { getVitafoodProductColor, hslToHsla, resolveVitafoodMaterialCode, formatVitafoodMaterialLabel } from '@/lib/vitafood-colors';
import { isFallCreek, isVitafood, isOlmue, isJelinek } from '@/lib/clients';
import { type OtherClientColorMode, OTHER_CLIENT_COLOR_MODES, buildOtherClientColorMap, getOtherClientFallbackColor } from '@/lib/chamber-colors';



// --- Color Palette Logic (Moved outside component to persist state) ---

const lotColorPalette = [
  'hsl(210, 80%, 55%)',  // Vivid Blue
  'hsl(0, 90%, 60%)',    // Bright Red
  'hsl(145, 70%, 45%)',  // Strong Green
  'hsl(50, 100%, 50%)',  // Bright Yellow
  'hsl(280, 70%, 60%)',  // Deep Purple
  'hsl(30, 100%, 55%)',  // Bold Orange
  'hsl(180, 70%, 45%)',  // Sharp Cyan
  'hsl(330, 85%, 60%)',  // Hot Pink
  'hsl(160, 100%, 35%)', // Teal
  'hsl(30, 40%, 40%)',   // Brown
  'hsl(80, 60%, 50%)',   // Lime Green
  'hsl(240, 60%, 60%)',  // Indigo
];

// Map to store assigned colors for each lot ID
const lotColorMap = new Map<string, string>();
let nextColorIndex = 0;

const getColorForLot = (colorKey: string) => {
    if (colorKey.startsWith('vitafood-prod-')) {
        const prodIdentifier = colorKey.replace('vitafood-prod-', '');
        return getVitafoodProductColor(prodIdentifier);
    }
    if (!lotColorMap.has(colorKey)) {
        let color: string;
        if (nextColorIndex < lotColorPalette.length) {
            color = lotColorPalette[nextColorIndex];
            nextColorIndex++;
        } else {
            // Generación determinista HSL para variedad infinita sin repetición
            const hash = Array.from(colorKey).reduce((acc, char) => acc + char.charCodeAt(0), 0);
            const hue = Math.round((hash * 137.507764) % 360);
            color = `hsl(${hue}, 80%, 48%)`;
        }
        lotColorMap.set(colorKey, color);
    }
    return lotColorMap.get(colorKey)!;
};

const isFallCreekItem = (item: StoredItem) => {
  if (item.type === 'otherFruit') {
    return item.ownerName?.toUpperCase() === 'FALL CREEK';
  }
  if (item.type === 'producerLot') {
    return item.exporterId === 'EXP004';
  }
  return false;
};

const isVitafoodOrPackagingItemStatic = (item: StoredItem) => {
  const name = (item.ownerName || '').toUpperCase();
  const id = (item.exporterId || '').toUpperCase();
  if (name.includes('FALL CREEK') || id.includes('FALL CREEK')) return false;
  return name.includes('VITAFOOD') || id.includes('VITAFOOD') || name.includes('EMBALAJE') || id.includes('EMBALAJE');
};

const isSmallOtherClientItem = (item: StoredItem): boolean => {
  if (item.type !== 'otherFruit') return false;
  if (isFallCreekItem(item) || isFallCreek(item.ownerName) || isFallCreek(item.exporterId)) return false;
  if (isVitafoodOrPackagingItemStatic(item) || isVitafood(item.ownerName) || isVitafood(item.exporterId)) return false;
  if (isOlmue(item.ownerName) || isOlmue(item.exporterId)) return false;
  if (isJelinek(item.ownerName) || isJelinek(item.exporterId)) return false;
  return true;
};

const getItemColorKey = (item: StoredItem, otherClientMode: OtherClientColorMode = 'lote') => {
  if (isFallCreekItem(item)) {
    return `${item.type}-${item.lotIdForColor}`;
  }
  if (isVitafoodOrPackagingItemStatic(item)) {
    const resolvedCode = resolveVitafoodMaterialCode(item.productCode, item.productName || item.varietyOrProduct || item.displayId);
    return `vitafood-prod-${resolvedCode}`;
  }
  if (item.type === 'otherFruit') {
    if (isSmallOtherClientItem(item)) {
      if (otherClientMode === 'cliente') {
        const clientKey = (item.exporterId || item.ownerName || 'SOCIO').trim().toUpperCase();
        return `other-client-${clientKey}`;
      }
      if (otherClientMode === 'variedad') {
        const prodKey = (item.varietyOrProduct || item.productName || item.variety || item.productCode || 'SIN-PRODUCTO').trim().toUpperCase();
        return `other-prod-${prodKey}`;
      }
      const clientScope = (item.exporterId || item.ownerName || 'SOCIO').trim().toUpperCase();
      const lotKey = (item.clientLotId || item.documentNumber || item.document || item.receptionId || '').trim().toUpperCase();
      return lotKey ? `other-lot-${clientScope}-${lotKey}` : `other-lot-${clientScope}`;
    }
    // Si tiene documento o recepción, diferenciamos por recepción/documento para fácil identificación visual
    const docKey = (item.documentNumber || item.document || item.receptionId || '').trim();
    if (docKey) {
      return `client-${item.ownerName || 'SOCIO'}-doc-${docKey}`;
    }
    return `client-${item.ownerName}`;
  }
  return `exporter-${item.exporterId || 'default'}`;
};


export default function CamarasPage() {
  const { user } = useUser();
  const firestore = useFirestore();
  const { data: exporters, loading: loadingExporters } = useFirestoreCollection<Exporter>('exporters');
  const { data: otherFruitReceptions, loading: loadingOtherFruit } = useFirestoreCollection<OtherFruitReception>('otherFruitReceptions');
  const { data: otherClients } = useFirestoreCollection<OtherClient>('otherClients');
  const { data: clientConfigs, loading: loadingConfigs } = useFirestoreCollection<ClientStorageConfig>('clientStorageConfigs');
  const { data: chamberSettings } = useFirestoreCollection<{ id: string; row13Enabled?: boolean; colsKLEnabled?: boolean; colsPQREnabled?: boolean; colsPQRSEnabled?: boolean }>('chamberSettings');
  const { data: usersMaster } = useFirestoreCollection<any>('usersMaster');

  const isVitafoodOrPackaging = React.useCallback((item?: StoredItem | null) => {
    if (!item) return false;
    const name = (item.ownerName || '').toUpperCase();
    const id = (item.exporterId || '').toUpperCase();
    if (name.includes('FALL CREEK') || id.includes('FALL CREEK')) return false;
    if (name.includes('VITAFOOD') || id.includes('VITAFOOD') || name.includes('EMBALAJE') || id.includes('EMBALAJE')) return true;
    const client = (otherClients || []).find(c => c.clientId === item.exporterId || c.name.toUpperCase() === name);
    return client?.type?.toLowerCase() === 'embalaje';
  }, [otherClients]);

  const pendingLotsQuery = useMemoFirebase(() => {
    if (!firestore) return null;
    return query(collection(firestore, 'chamberLots'), where('status', '==', 'Pendiente por Almacenar'));
  }, [firestore]);
  const { data: pendingLots, isLoading: loadingPendingLots } = useCollection<ChamberLot>(pendingLotsQuery);

  const storedLotsQuery = useMemoFirebase(() => {
    if (!firestore) return null;
    return query(collection(firestore, 'chamberLots'), where('status', '==', 'Almacenado'));
  }, [firestore]);
  const { data: storedLots, isLoading: loadingStoredLots } = useCollection<ChamberLot>(storedLotsQuery);


  const [lotToStore, setLotToStore] = React.useState<ChamberLot | null>(null);
  const [coordToRelocate, setCoordToRelocate] = React.useState<{ chamberId: string, coordinate: string } | null>(null);
  const [isStoreDialogOpen, setStoreDialogOpen] = React.useState(false);
  const [isRelocateDialogOpen, setRelocateDialogOpen] = React.useState(false);
  const [latestTemperatures, setLatestTemperatures] = React.useState<Record<string, ChamberTemperature | null>>({});
  const { toast } = useToast();
  const [showChamberStatus, setShowChamberStatus] = React.useState(true);
  const [chamberColorModes, setChamberColorModes] = React.useState<Record<string, OtherClientColorMode>>({});
  const [importingTemps, setImportingTemps] = React.useState(false);
  const tempFileInputRef = React.useRef<HTMLInputElement>(null);

  const [editingItem, setEditingItem] = React.useState<StoredItem | null>(null);
  const [obsText, setObsText] = React.useState('');
  const [isSavingObs, setIsSavingObs] = React.useState(false);
  const [clientProducts, setClientProducts] = React.useState<any[]>([]);
  const [loadingProducts, setLoadingProducts] = React.useState(false);
  const [docText, setDocText] = React.useState('');
  const [selectedProductCode, setSelectedProductCode] = React.useState('');

  const currentUserMaster = React.useMemo(() => {
    if (!user?.email || !usersMaster) return null;
    const emailUsername = user.email.split('@')[0].toLowerCase();
    return usersMaster.find(u => typeof u.userName === 'string' && u.userName.toLowerCase() === emailUsername) || null;
  }, [user, usersMaster]);

  const isMaestro = currentUserMaster?.profileId === 'MAESTRO' || user?.email === 'francisco.villarreal@outlook.es' || user?.email?.split('@')[0].toLowerCase() === 'francisco';
  const isJlog = currentUserMaster?.profileId === 'JEF_LOG' || user?.email === 'jlog@frio.cl';
  const loading = loadingPendingLots || loadingStoredLots || loadingOtherFruit || loadingExporters || loadingConfigs;
  
  React.useEffect(() => {
    if (!firestore) return;

    const unsubscribers = Object.keys(chambersConfig).map(chamberId => {
      const q = query(
        collection(firestore, 'chamberTemperatures'),
        orderBy('timestamp', 'desc'),
        limit(1)
      );

      return onSnapshot(q, (snapshot) => {
        if (!snapshot.empty) {
          const latestTemp = snapshot.docs[0].data() as ChamberTemperature;
          setLatestTemperatures(prev => ({
            ...prev,
            [chamberId]: latestTemp
          }));
        }
      });
    });

    return () => unsubscribers.forEach(unsub => unsub());
  }, [firestore]);

  React.useEffect(() => {
    if (!editingItem || !firestore || !editingItem.exporterId) {
      setClientProducts([]);
      return;
    }
    setLoadingProducts(true);
    const clientIdsToFetch = isOlmue(editingItem.exporterId) || isOlmue(editingItem.ownerName)
      ? [editingItem.exporterId]
      : [editingItem.exporterId, '99999'];
    const q = query(
      collection(firestore, 'packagingMaster'),
      where('clientId', 'in', clientIdsToFetch)
    );
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const items: any[] = [];
      snapshot.forEach((doc) => {
        items.push({ id: doc.id, ...doc.data() });
      });
      setClientProducts(items);
      setLoadingProducts(false);
    }, (error) => {
      console.error("Error fetching client products:", error);
      setClientProducts([]);
      setLoadingProducts(false);
    });
    return () => unsubscribe();
  }, [editingItem, firestore]);


  const { sortedPendingLots, storedItemsByChamber, chamberOccupancy, totalNetWeightInStock, exporterMap, allLotsInChambers } = React.useMemo(() => {
    const allStoredLots = storedLots || [];
    const allOtherFruitReceptions = otherFruitReceptions || [];

    const calculatedExporterMap = (exporters || []).reduce((acc, exp) => {
      acc[exp.exporterId] = exp.name;
      return acc;
    }, {} as Record<string, string>);
    const calculatedPendingLots = (pendingLots || [])
      .sort((a, b) => safeToMillis(a.receptionDate) - safeToMillis(b.receptionDate));

    const configs = clientConfigs || [];

    // Mapa dinámico descripción -> código de material para ítems Vitafood donde falte productCode puntual
    const vitafoodNameToCodeMap = new Map<string, string>();
    allOtherFruitReceptions.forEach(reception => {
      (reception.items || []).forEach(item => {
        if (item?.productCode && item?.productName) {
          const cleanCode = item.productCode.trim().replace(/^MATERIAL\s+/i, '').trim();
          const cleanName = item.productName.trim().toUpperCase();
          if (/^\d+$/.test(cleanCode) && cleanName) {
            vitafoodNameToCodeMap.set(cleanName, cleanCode);
          }
        }
      });
    });
      
    const allStoredItems: StoredItem[] = [
      ...allStoredLots
        .filter(lot => lot.chamberId && lot.coordinate && lot.binCount > 0)
        .map(lot => ({
            id: lot.id,
            type: 'producerLot' as const,
            displayId: lot.displayLotId,
            lotIdForColor: lot.displayLotId,
            ownerName: lot.producerShortName,
            varietyOrProduct: lot.variety,
            quantity: lot.binCount,
            unit: 'Bins' as const,
            chamberId: lot.chamberId!,
            coordinate: lot.coordinate!,
            receptionId: null, // Not applicable for producer lots
            itemIndex: -1, // Not applicable
            netWeightPerBin: lot.netWeightPerBin || 0,
            clientLotId: undefined,
            exporterId: lot.exporterId,
        })),
      ...allOtherFruitReceptions
        .flatMap(reception => (reception.items || [])
            .map((item, index) => ({ item, index })) // Map to include original index
            .filter(({ item }) => item && item.status === 'Almacenado' && item.storageLocation?.chamberId && item.storageLocation?.coordinate && item.quantity > 0)
            .map(({ item, index }) => { // Use original index
                const resolvedCode = item.productCode || vitafoodNameToCodeMap.get((item.productName || '').trim().toUpperCase());
                return {
                    id: `${reception.id}-${index}`,
                    type: 'otherFruit' as const,
                    displayId: resolvedCode || item.productCode,
                    lotIdForColor: item.clientLotId 
                        ? `${reception.displayLotId || reception.id}-${item.clientLotId}-${item.productName}` 
                        : `${reception.displayLotId || reception.id}-${item.productName}`,
                    ownerName: reception.clientName,
                    varietyOrProduct: item.variety ? `${item.productName} (${item.variety})` : item.productName,
                    quantity: item.quantity,
                    unit: reception.unit,
                    chamberId: item.storageLocation!.chamberId,
                    coordinate: item.storageLocation!.coordinate,
                    receptionId: reception.id,
                    itemIndex: index, // This is now the correct original index
                    netWeightPerBin: 0,
                    clientLotId: item.clientLotId,
                    variety: item.variety,
                    fruitType: item.fruitType,
                    observation: item.observation,
                    exporterId: reception.clientId,
                    document: reception.document,
                    documentNumber: reception.documentNumber,
                    palletId: item.palletId || item.containerId || (item as any).ump,
                    containerId: item.containerId || item.palletId || (item as any).ump,
                    productCode: resolvedCode || item.productCode,
                    productName: item.productName,
                };
            })
        )
    ];

    if (typeof window !== 'undefined' && window.location.hostname === 'localhost') {
        allStoredItems.push(...mockStoredItems);
    }
    
    const calculatedTotalNetWeight = allStoredItems
        .filter(item => item.type === 'producerLot')
        .reduce((sum, item) => sum + (item.quantity * (item.netWeightPerBin || 0)), 0);


    const calculatedStoredItemsByChamber = allStoredItems.reduce((acc, item) => {
        if (!acc[item.chamberId]) {
          acc[item.chamberId] = {};
        }
        if (!acc[item.chamberId][item.coordinate]) {
          acc[item.chamberId][item.coordinate] = [];
        }
        acc[item.chamberId][item.coordinate].push(item);
        return acc;
    }, {} as Record<string, Record<string, StoredItem[]>>);


    const calculatedChamberOccupancy = Object.keys(chambersConfig).reduce((acc, chamberId) => {
        const chamberConfig = chambersConfig[chamberId];
        const isChamberColsKLEnabled = chamberId === 'CAMARA-3' && !!chamberSettings?.find(s => s.id === chamberId)?.colsKLEnabled;
        const isChamberColsPQRSEnabled = chamberId === 'CAMARA-4' && !!chamberSettings?.find(s => s.id === chamberId)?.colsPQRSEnabled;
        const isChamberColsPQREnabled = chamberId === 'CAMARA-5' && !!chamberSettings?.find(s => s.id === chamberId)?.colsPQREnabled;
        const itemsInThisChamber = allStoredItems.filter(item => item.chamberId === chamberId);
        
        // Find if any client has an override for this chamber
        const clientWithOverride = configs.find(c => c.chamberOverrides?.[chamberId]);
        let baseCapacity = chamberConfig.capacity;
        if (isChamberColsKLEnabled) baseCapacity += 160;
        if (isChamberColsPQRSEnabled) baseCapacity += 400;
        if (isChamberColsPQREnabled) baseCapacity += 300;
        const totalCapacity = clientWithOverride?.chamberOverrides?.[chamberId] || baseCapacity;

        const occupiedEquivalentBins = itemsInThisChamber.reduce((sum, item) => {
            if (item.unit === 'Bins') {
                return sum + item.quantity;
            } else if (item.unit === 'Pallets') {
                if (isVitafoodOrPackaging(item)) {
                    return sum + 2; // 1 pallet of packaging = 2 bins equiv
                }
                return sum + item.quantity; // Pallets now count as 1 unit for occupancy
            }
            return sum;
        }, 0);

        const totalPalletsInChamber = itemsInThisChamber.reduce((sum, item) => {
            if (item.unit === 'Pallets') {
                return sum + (isVitafoodOrPackaging(item) ? 1 : item.quantity);
            }
            return sum;
        }, 0);

        acc[chamberId] = {
            occupied: occupiedEquivalentBins,
            total: totalCapacity,
            percentage: totalCapacity > 0 ? (occupiedEquivalentBins / totalCapacity) * 100 : 0,
            pallets: totalPalletsInChamber,
        };
        return acc;
    }, {} as Record<string, {occupied: number; total: number; percentage: number; pallets: number}>);


    return { 
        sortedPendingLots: calculatedPendingLots, 
        storedItemsByChamber: calculatedStoredItemsByChamber, 
        chamberOccupancy: calculatedChamberOccupancy,
        totalNetWeightInStock: calculatedTotalNetWeight,
        exporterMap: calculatedExporterMap,
        allLotsInChambers: allStoredLots,
    };
  }, [pendingLots, storedLots, otherFruitReceptions, exporters, chamberSettings]);

  const getCoordVariety = (cId: string, coordinate: string) => {
      const items = storedItemsByChamber[cId]?.[coordinate] || [];
      if (items.length === 0) return null;
      return items[0].varietyOrProduct || null;
  };

  const renderVarietyBorders = (cId: string, colIdx: number, rowIdx: number, config: any) => {
      const currentVariety = getCoordVariety(cId, `${config.columns[colIdx].name}${config.rows[rowIdx]}`);
      if (!currentVariety) return null;

      let showRight = false;
      let showLeft = false;
      let showBottom = false;
      let showTop = false;

      // Right neighbor
      if (colIdx < config.columns.length - 1) {
          const rightCoord = `${config.columns[colIdx + 1].name}${config.rows[rowIdx]}`;
          const rightVariety = getCoordVariety(cId, rightCoord);
          if (rightVariety && rightVariety !== currentVariety) {
              showRight = true;
          }
      }

      // Left neighbor
      if (colIdx > 0) {
          const leftCoord = `${config.columns[colIdx - 1].name}${config.rows[rowIdx]}`;
          const leftVariety = getCoordVariety(cId, leftCoord);
          if (leftVariety && leftVariety !== currentVariety) {
              showLeft = true;
          }
      }

      // Bottom neighbor
      if (rowIdx < config.rows.length - 1) {
          const bottomCoord = `${config.columns[colIdx].name}${config.rows[rowIdx + 1]}`;
          const bottomVariety = getCoordVariety(cId, bottomCoord);
          if (bottomVariety && bottomVariety !== currentVariety) {
              showBottom = true;
          }
      }

      // Top neighbor
      if (rowIdx > 0) {
          const topCoord = `${config.columns[colIdx].name}${config.rows[rowIdx - 1]}`;
          const topVariety = getCoordVariety(cId, topCoord);
          if (topVariety && topVariety !== currentVariety) {
              showTop = true;
          }
      }

      return (
          <>
              {showRight && <div className="absolute right-0 top-0 bottom-0 w-[4px] bg-[#ef4444] z-30 pointer-events-none" />}
              {showLeft && <div className="absolute left-0 top-0 bottom-0 w-[4px] bg-[#ef4444] z-30 pointer-events-none" />}
              {showBottom && <div className="absolute bottom-0 left-0 right-0 h-[4px] bg-[#ef4444] z-30 pointer-events-none" />}
              {showTop && <div className="absolute top-0 left-0 right-0 h-[4px] bg-[#ef4444] z-30 pointer-events-none" />}
          </>
      );
  };

  const handleStoreClick = (lot: ChamberLot) => {
    setLotToStore(lot);
    setStoreDialogOpen(true);
  };
  
  const handleRelocateClick = (chamberId: string, coordinate: string) => {
    setCoordToRelocate({ chamberId, coordinate });
    setRelocateDialogOpen(true);
  }

  const handleStoreInChamber = async ({ chamberId, coordinate: startCoordinate }: { chamberId: string; coordinate: string; }) => {
    if (!lotToStore || !firestore) return;
  
    const clientConfig = (clientConfigs || []).find(c => c.clientName.toUpperCase() === lotToStore.producerShortName.toUpperCase());
    const BINS_PER_COORDINATE = clientConfig?.binsPerCoordinate || 6;
    const PALLETS_PER_COORDINATE = clientConfig?.palletsPerCoordinate || 3;
    const isChamberRow13Enabled = !!chamberSettings?.find(s => s.id === chamberId)?.row13Enabled;
    const isChamberColsKLEnabled = chamberId === 'CAMARA-3' && !!chamberSettings?.find(s => s.id === chamberId)?.colsKLEnabled;
    const isChamberColsPQREnabled = chamberId === 'CAMARA-5' && !!chamberSettings?.find(s => s.id === chamberId)?.colsPQREnabled;
    const isChamberColsPQRSEnabled = chamberId === 'CAMARA-4' && !!chamberSettings?.find(s => s.id === chamberId)?.colsPQRSEnabled;
    const chamberConfig = getEffectiveChamberConfig(chambersConfig[chamberId], isChamberRow13Enabled, isChamberColsKLEnabled, isChamberColsPQREnabled, isChamberColsPQRSEnabled);
    const exporter = (exporters || []).find(e => e.exporterId === lotToStore.exporterId);
    const strategy = exporter?.storageStrategy || 'secuencial';
  
    // 1. Get a fresh snapshot of all occupied coordinates
    const occupiedCoordinates = new Map<string, { displayLotId: string; binCount: number }[]>();
    (allLotsInChambers || [])
      .filter(l => l.chamberId === chamberId && l.coordinate)
      .forEach(l => {
          if (!occupiedCoordinates.has(l.coordinate!)) {
              occupiedCoordinates.set(l.coordinate!, []);
          }
          occupiedCoordinates.get(l.coordinate!)!.push({ displayLotId: l.displayLotId, binCount: l.binCount });
      });
    (otherFruitReceptions || []).forEach(reception => {
        (reception.items || []).forEach(item => {
            if (item.status === 'Almacenado' && item.storageLocation?.chamberId === chamberId && item.storageLocation.coordinate) {
                 if (!occupiedCoordinates.has(item.storageLocation.coordinate)) {
                    occupiedCoordinates.set(item.storageLocation.coordinate, []);
                }
                // Mark as full to prevent mixing different products
                occupiedCoordinates.get(item.storageLocation.coordinate)!.push({ displayLotId: `other_${reception.id}`, binCount: BINS_PER_COORDINATE });
            }
        });
    });
    
    let binsToStore = lotToStore.binCount;
    const batch = writeBatch(firestore);
    
    // 2. PASS 1: Fill partially filled coordinates that contain the SAME lot ID.
    // This prioritizes grouping same lots together. This is independent of FIFO/sequential strategy.
    const allPossibleCoordsSequentially = getSortedCoordinates(chamberConfig, 'secuencial');
    for (const coord of allPossibleCoordsSequentially) {
        if (binsToStore === 0) break;

        const lotsInCoord = occupiedCoordinates.get(coord);
        if (lotsInCoord && lotsInCoord.length > 0) {
            const isSameLot = lotsInCoord.every(l => l.displayLotId === lotToStore.displayLotId);
            if (isSameLot) {
                const binsInCoord = lotsInCoord.reduce((sum, l) => sum + l.binCount, 0);
                const spaceAvailable = BINS_PER_COORDINATE - binsInCoord;
                
                if (spaceAvailable > 0) {
                    const binsToAdd = Math.min(binsToStore, spaceAvailable);
                    
                    const newLotFractionRef = doc(collection(firestore, 'chamberLots'));
                    batch.set(newLotFractionRef, {
                        ...lotToStore,
                        id: newLotFractionRef.id,
                        binCount: binsToAdd,
                        chamberId: chamberId,
                        coordinate: coord,
                        status: 'Almacenado',
                        storedAt: serverTimestamp()
                    });
                    binsToStore -= binsToAdd;
                    
                    // Update our in-memory map to reflect this change for the next step
                    lotsInCoord.push({displayLotId: lotToStore.displayLotId, binCount: binsToAdd});
                }
            }
        }
    }
    
    // 3. PASS 2: Store remaining bins in empty coordinates based on the selected strategy.
    if (binsToStore > 0) {
        // Get all available coordinates, ordered by the selected strategy
        const strategyPath = getSortedCoordinates(chamberConfig, strategy);
        const availableCoordsInStrategyOrder = strategyPath.filter(coord => !occupiedCoordinates.has(coord));

        // The user selected a startCoordinate. Find its index in our strategy-ordered list.
        const startIndex = availableCoordsInStrategyOrder.indexOf(startCoordinate);
        
        if (startIndex === -1) {
            toast({ variant: 'destructive', title: 'Error de ubicación', description: `La coordenada de inicio (${startCoordinate}) no es válida o ya está ocupada.` });
            return;
        }

        // The coordinates to fill are from the start index onwards in the strategy-ordered list.
        const coordinatesToFill = availableCoordsInStrategyOrder.slice(startIndex);

        for (const coord of coordinatesToFill) {
            if (binsToStore === 0) break;
            
            const binsToAdd = Math.min(binsToStore, BINS_PER_COORDINATE);
            
            const newLotFractionRef = doc(collection(firestore, 'chamberLots'));
            batch.set(newLotFractionRef, {
                ...lotToStore,
                id: newLotFractionRef.id,
                binCount: binsToAdd,
                chamberId: chamberId,
                coordinate: coord,
                status: 'Almacenado',
                storedAt: serverTimestamp()
            });
            binsToStore -= binsToAdd;
        }
    }

    if (binsToStore > 0) {
        toast({ variant: 'destructive', title: 'Error de espacio', description: `No se encontraron coordenadas suficientes. Quedaron ${binsToStore} sin almacenar.` });
        return;
    }

    // 4. Delete the original "Pendiente" lot
    const originalLotRef = doc(firestore, 'chamberLots', lotToStore.id);
    batch.delete(originalLotRef);

    try {
        await batch.commit();
        toast({ title: 'Éxito', description: `Lote ${lotToStore.displayLotId} almacenado en ${chamberConfig.name}.` });
    } catch (e: any) {
        console.error("Error al almacenar en cámara: ", e);
        toast({ variant: 'destructive', title: 'Error', description: 'Ocurrió un error al guardar.' });
        errorEmitter.emit('permission-error', new FirestorePermissionError({
            path: 'chamberLots',
            operation: 'write'
        }));
    } finally {
        setStoreDialogOpen(false);
    }
  };

  const handleRelocate = async ({ targetChamberId, targetCoordinate, quantityToRelocate, selectedItemIds }: { targetChamberId: string; targetCoordinate: string; quantityToRelocate: number; selectedItemIds?: string[] }) => {
    if (!coordToRelocate || !firestore) return;

    const { chamberId: sourceChamberId, coordinate: sourceCoordinate } = coordToRelocate;

    // Find all lot documents that are in the source coordinate (none if relocating specific individual bins)
    const lotsToMove = selectedItemIds ? [] : (storedLots || []).filter(
      (lot) =>
        lot.chamberId === sourceChamberId &&
        lot.coordinate === sourceCoordinate
    );
     // Find all other fruit items that are in the source coordinate
    const fruitItemsToMove = (otherFruitReceptions || []).flatMap(reception =>
        reception.items
            .map((item, index) => ({ item, index })) // Get original index
            .filter(({ item }) => item.status === 'Almacenado' && item.storageLocation?.chamberId === sourceChamberId && item.storageLocation?.coordinate === sourceCoordinate)
            .filter(({ item, index }) => !selectedItemIds || selectedItemIds.includes(`${reception.id}-${index}`)) // Filter by selected bin IDs
            .map(({item, index}) => ({ reception, item, index })) // Pass original index
    );

    if (lotsToMove.length === 0 && fruitItemsToMove.length === 0) {
      toast({ title: 'Error', description: 'No se encontró nada que mover en la coordenada de origen.', variant: 'destructive' });
      setRelocateDialogOpen(false);
      return;
    }
    
    try {
        const batch = writeBatch(firestore);
        let remaining = quantityToRelocate;

        // 1. Process Cherry ChamberLots
        for (const lot of lotsToMove) {
            if (remaining <= 0) break;
            const avail = lot.binCount;
            const amountToMove = Math.min(avail, remaining);
            if (amountToMove <= 0) continue;

            const lotRef = doc(firestore, 'chamberLots', lot.id);
            if (amountToMove === avail) {
                // Move full document
                batch.update(lotRef, {
                    chamberId: targetChamberId,
                    coordinate: targetCoordinate,
                });
            } else {
                // Partial split: decrease original
                batch.update(lotRef, {
                    binCount: avail - amountToMove,
                });
                // Create new fraction document in target
                const newLotFractionRef = doc(collection(firestore, 'chamberLots'));
                batch.set(newLotFractionRef, {
                    ...lot,
                    id: newLotFractionRef.id,
                    binCount: amountToMove,
                    chamberId: targetChamberId,
                    coordinate: targetCoordinate,
                    status: 'Almacenado',
                    storedAt: serverTimestamp()
                });
            }
            remaining -= amountToMove;
        }

        // 2. Process Other Fruit items
        const fruitUpdatesByReception: Record<string, any[]> = {};
        const getReceptionItemsArray = (receptionId: string, initialItems: any[]) => {
            if (!fruitUpdatesByReception[receptionId]) {
                fruitUpdatesByReception[receptionId] = JSON.parse(JSON.stringify(initialItems));
            }
            return fruitUpdatesByReception[receptionId];
        };

        const isRelocatingPackaging = fruitItemsToMove.some(({ reception, item }) =>
            isVitafoodOrPackaging({
                ...item,
                ownerName: reception.clientName,
                exporterId: reception.clientId,
            } as any)
        );

        if (isRelocatingPackaging) {
            let palletsLeft = quantityToRelocate;
            for (const { reception, item, index } of fruitItemsToMove) {
                if (palletsLeft <= 0) break;

                const itemsArray = getReceptionItemsArray(reception.id, reception.items);
                const itemToUpdate = itemsArray[index];

                if (itemToUpdate) {
                    itemToUpdate.storageLocation = {
                        chamberId: targetChamberId,
                        coordinate: targetCoordinate,
                    };
                    itemToUpdate.storedAt = new Date();
                    itemToUpdate.storedByUserName = user?.email || (user?.isAnonymous ? 'Anónimo' : user?.displayName || 'N/A');
                    itemToUpdate.storedByUserId = user?.uid || undefined;
                    palletsLeft--;
                }
            }
        } else {
            for (const { reception, item, index } of fruitItemsToMove) {
                if (remaining <= 0) break;
                const avail = item.quantity;
                const amountToMove = Math.min(avail, remaining);
                if (amountToMove <= 0) continue;

                const itemsArray = getReceptionItemsArray(reception.id, reception.items);
                const itemToUpdate = itemsArray[index];

                if (itemToUpdate) {
                    if (amountToMove === avail) {
                        // Move full item
                        itemToUpdate.storageLocation = {
                            chamberId: targetChamberId,
                            coordinate: targetCoordinate,
                        };
                    } else {
                        // Split item: decrease original
                        itemToUpdate.quantity = avail - amountToMove;
                        // Add new split item in target
                        itemsArray.push({
                            ...itemToUpdate,
                            quantity: amountToMove,
                            status: 'Almacenado',
                            storageLocation: {
                                chamberId: targetChamberId,
                                coordinate: targetCoordinate,
                            },
                            storedAt: new Date(),
                            storedByUserName: user?.email || (user?.isAnonymous ? 'Anónimo' : user?.displayName || 'N/A'),
                            storedByUserId: user?.uid || undefined,
                        });
                    }
                }
                remaining -= amountToMove;
            }
        }

        // Apply all other fruit updates
        Object.entries(fruitUpdatesByReception).forEach(([receptionId, updatedItems]) => {
            const receptionRef = doc(firestore, 'otherFruitReceptions', receptionId);
            batch.update(receptionRef, { items: updatedItems });
        });

        await batch.commit();
        
        toast({ 
            title: 'Éxito', 
            description: isRelocatingPackaging 
                ? `Se reubicaron ${quantityToRelocate} pallet(s) a ${chambersConfig[targetChamberId].name} - ${targetCoordinate}.` 
                : `Se reubicaron ${quantityToRelocate} unidades a ${chambersConfig[targetChamberId].name} - ${targetCoordinate}.` 
        });

    } catch (e: any) {
        console.error("Error al reubicar: ", e);
        toast({ variant: 'destructive', title: 'Error', description: 'Ocurrió un error al reubicar.' });
        errorEmitter.emit('permission-error', new FirestorePermissionError({
            path: 'chamberLots or otherFruitReceptions',
            operation: 'update'
        }));
    } finally {
        setRelocateDialogOpen(false);
    }
  };
  
  const handleClearChamberStock = async (chamberId: string) => {
    if (!firestore) return;

    const chamberConfig = chambersConfig[chamberId];
    const chamberName = chamberConfig?.name || chamberId;

    try {
      const batch = writeBatch(firestore);
      let deletionCount = 0;

      // 1. Delete producer lots (chamberLots) in this chamber
      const chamberLotsRef = collection(firestore, 'chamberLots');
      const lotsQuery = query(
        chamberLotsRef,
        where('chamberId', '==', chamberId)
      );
      const lotsSnapshot = await getDocs(lotsQuery);
      lotsSnapshot.forEach((doc) => {
        batch.delete(doc.ref);
        deletionCount++;
      });

      // 2. Handle items stored in this chamber within otherFruitReceptions
      const otherFruitRef = collection(firestore, 'otherFruitReceptions');
      const otherFruitSnapshot = await getDocs(otherFruitRef);
      
      otherFruitSnapshot.forEach((receptionDoc) => {
        const data = receptionDoc.data() as OtherFruitReception;
        if (!data.items) return;

        // Check if any item in this reception is stored in the target chamber
        const hasItemsInChamber = data.items.some(
          item => item.status === 'Almacenado' && item.storageLocation?.chamberId === chamberId
        );

        if (hasItemsInChamber) {
          // Filter out items stored in this chamber
          const updatedItems = data.items.filter(
            item => !(item.status === 'Almacenado' && item.storageLocation?.chamberId === chamberId)
          );

          if (updatedItems.length === 0) {
            // Delete the entire document if no items remain
            batch.delete(receptionDoc.ref);
            deletionCount++;
          } else {
            // Check if there are still stored items left
            const hasStoredLeft = updatedItems.some(item => item.status === 'Almacenado');
            const hasPendingLeft = updatedItems.some(item => 
              item.status === 'Pendiente de almacenar' || 
              item.status === 'Pendiente de recibir' || 
              item.status === 'Recibido'
            );
            
            let newStatus = data.status;
            if (hasStoredLeft && hasPendingLeft) {
              newStatus = 'Parcialmente Almacenado';
            } else if (hasStoredLeft) {
              newStatus = 'Almacenado';
            } else if (hasPendingLeft) {
              newStatus = 'Pendiente de almacenar';
            }

            batch.update(receptionDoc.ref, {
              items: updatedItems,
              status: newStatus,
              updatedAt: serverTimestamp()
            });
            deletionCount++;
          }
        }
      });

      if (deletionCount === 0) {
        toast({ title: 'Sin Stock', description: `No hay lotes en la ${chamberName} para limpiar.` });
        return;
      }

      await batch.commit();

      // Clear localStorage coordinate memory if the cleared chamber matches the last used chamber
      try {
        if (typeof window !== 'undefined' && window.localStorage) {
          const lastChamberId = window.localStorage.getItem('frio_last_chamber_id');
          if (lastChamberId === chamberId) {
            window.localStorage.removeItem('frio_last_chamber_id');
            window.localStorage.removeItem('frio_last_coordinate');
          }
        }
      } catch (err) {
        console.error('Error clearing localStorage:', err);
      }

      toast({ title: 'Éxito', description: `El stock de la ${chamberName} ha sido eliminado.` });
    } catch (e: any) {
      console.error(`Error al limpiar el stock de la cámara ${chamberId}: `, e);
      toast({ variant: 'destructive', title: 'Error', description: 'Ocurrió un error al limpiar el stock de la cámara.' });
      errorEmitter.emit('permission-error', new FirestorePermissionError({
          path: 'chamberLots or otherFruitReceptions',
          operation: 'delete'
      }));
    }
  };

  const handleEditObservationClick = (item: StoredItem) => {
    setEditingItem(item);
    setObsText(item.observation || '');
    setDocText(item.document || '');
    setSelectedProductCode(item.displayId || '');
  };

  const handleSaveObservation = async () => {
    if (!editingItem || !firestore) return;
    setIsSavingObs(true);
    try {
      if (editingItem.type === 'otherFruit' && editingItem.receptionId) {
        const receptionRef = doc(firestore, 'otherFruitReceptions', editingItem.receptionId);
        const receptionSnap = await getDoc(receptionRef);
        if (receptionSnap.exists()) {
          const data = receptionSnap.data();
          const items = data.items || [];
          if (items[editingItem.itemIndex]) {
            const selectedProd = clientProducts.find(p => p.code === selectedProductCode);
            if (selectedProd) {
              items[editingItem.itemIndex].productCode = selectedProd.code;
              items[editingItem.itemIndex].productName = selectedProd.name;
            }
            items[editingItem.itemIndex].observation = obsText.trim() || null;

            const updateData: any = { items };
            if (docText.trim()) {
              updateData.document = docText.trim();
            }

            await updateDoc(receptionRef, updateData);
            toast({
              title: 'Éxito',
              description: 'Información del lote actualizada correctamente.',
            });
          }
        }
      }
      setEditingItem(null);
    } catch (error: any) {
      console.error('Error updating lot details:', error);
      toast({
        variant: 'destructive',
        title: 'Error',
        description: error.message || 'No se pudo guardar la información.',
      });
    } finally {
      setIsSavingObs(false);
    }
  };


  const handleTempExcelUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !firestore) return;

    setImportingTemps(true);
    try {
      const records = await parseTemperatureExcel(file);
      if (records.length === 0) {
        toast({ variant: 'destructive', title: 'Sin Datos', description: 'No se encontraron registros de temperatura válidos.' });
        return;
      }

      // Fetch recent records to find the latest timestamp for each chamber without index requirement
      const q = query(
        collection(firestore, 'chamberTemperatures'),
        orderBy('timestamp', 'desc'),
        limit(500)
      );
      const snap = await getDocs(q);
      const existingKeys = new Set<string>();
      snap.forEach(docSnap => {
        const data = docSnap.data();
        const chId = data.chamberId;
        const ts = data.timestamp;
        if (chId && ts) {
          const time = safeToMillis(ts);
          existingKeys.add(`${chId}_${time}`);
        }
      });

      // Filter only records that are not already present in the DB
      const newRecords = records.filter(record => {
        const key = `${record.chamberId}_${record.date.getTime()}`;
        return !existingKeys.has(key);
      });

      if (newRecords.length === 0) {
        toast({ title: 'Planilla al Día', description: 'No hay nuevos registros para importar. Todos los datos ya están registrados.' });
        return;
      }

      // Write in batches of 400
      const CHUNK_SIZE = 400;
      let committedCount = 0;
      
      for (let i = 0; i < newRecords.length; i += CHUNK_SIZE) {
        const chunk = newRecords.slice(i, i + CHUNK_SIZE);
        const batch = writeBatch(firestore);
        
        chunk.forEach(record => {
          const docId = `${record.chamberId}_${record.date.getTime()}`;
          const docRef = doc(firestore, 'chamberTemperatures', docId);
          batch.set(docRef, {
            chamberId: record.chamberId,
            temperature: record.temperature,
            timestamp: Timestamp.fromDate(record.date),
            userId: user?.uid || null,
            userName: user?.email || (user?.isAnonymous ? 'Anónimo' : user?.displayName || 'N/A'),
          });
        });
        
        await batch.commit();
        committedCount += chunk.length;
      }

      toast({ title: 'Éxito', description: `Se han importado ${committedCount} nuevos registros de climatización.` });
    } catch (err: any) {
      console.error('Error importing temperature Excel:', err);
      toast({ variant: 'destructive', title: 'Error de Importación', description: err.message || 'No se pudo procesar el archivo Excel.' });
    } finally {
      setImportingTemps(false);
      if (tempFileInputRef.current) tempFileInputRef.current.value = '';
    }
  };

  const lotsInCoordToRelocate = coordToRelocate ? storedItemsByChamber[coordToRelocate.chamberId]?.[coordToRelocate.coordinate] || [] : [];


  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 bg-card p-6 rounded-lg border shadow-sm">
        <div>
          <h1 className="text-2xl font-bold text-[#004b8d]">Cámaras de Almacenamiento</h1>
          <p className="text-sm text-muted-foreground">Monitoreo de clima, stock y movimientos en cámaras.</p>
        </div>
        {(isMaestro || isJlog) && (
          <div className="flex items-center gap-2">
            <Input
              type="file"
              ref={tempFileInputRef}
              className="hidden"
              accept=".xlsx,.xls"
              onChange={handleTempExcelUpload}
            />
            <Button
              onClick={() => tempFileInputRef.current?.click()}
              className="bg-[#7aba28] hover:bg-[#6aa423] text-white font-bold"
              disabled={importingTemps}
            >
              {importingTemps ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Importando...
                </>
              ) : (
                <>
                  <Upload className="mr-2 h-4 w-4" />
                  Importar Planilla de Clima
                </>
              )}
            </Button>
          </div>
        )}
      </div>

      <Card>
        <CardHeader>
            <div>
              <CardTitle>Lotes de Productor Pendientes</CardTitle>
              <CardDescription>Lotes que esperan ser asignados a una cámara.</CardDescription>
            </div>
            <div className="hidden md:block">
              <ExternalReceptionUploader />
            </div>
        </CardHeader>
        <CardContent>
          {/* Mobile View */}
          <div className="md:hidden space-y-3">
              {loading ? (
                  Array.from({ length: 2 }).map((_, i) => <Skeleton key={i} className="h-36 w-full" />)
              ) : (sortedPendingLots || []).length > 0 ? (
                  sortedPendingLots.map((lot) => (
                      <Card key={lot.id} className="p-4">
                          <div className="flex justify-between items-start">
                              <div>
                                  <CardTitle className="text-lg">{lot.displayLotId}</CardTitle>
                                  <CardDescription>{lot.producerShortName} / {exporterMap[lot.exporterId] || lot.exporterId}</CardDescription>
                              </div>
                              <Button size="lg" onClick={() => handleStoreClick(lot)}>Almacenar</Button>
                          </div>
                          <div className="mt-4 text-sm">
                              <p><strong>Bins:</strong> {lot.binCount}</p>
                              <p><strong>Fecha Recepción:</strong> {formatLocaleDate(lot.receptionDate)}</p>
                          </div>
                      </Card>
                  ))
              ) : (
                  <div className="h-24 text-center flex items-center justify-center">
                      <p>No hay lotes de productor pendientes.</p>
                  </div>
              )}
          </div>

          {/* Desktop View */}
          <div className="hidden md:block rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="hidden sm:table-cell">Fecha Recepción</TableHead>
                  <TableHead>ID Lote</TableHead>
                  <TableHead className="hidden md:table-cell">Productor</TableHead>
                  <TableHead>N° Bins</TableHead>
                  <TableHead className="hidden lg:table-cell">Exportador</TableHead>
                  <TableHead className="text-right">Acciones</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {loading ? (
                  Array.from({ length: 3 }).map((_, i) => <TableRow key={i}><TableCell colSpan={6}><Skeleton className="h-4 w-full" /></TableCell></TableRow>)
                ) : (sortedPendingLots || []).length > 0 ? (
                  sortedPendingLots.map((lot) => (
                    <TableRow key={lot.id}>
                      <TableCell className="text-sm">{formatLocaleDate(lot.receptionDate, { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute:'2-digit' })}</TableCell>
                      <TableCell className="font-medium">{lot.displayLotId}</TableCell>
                      <TableCell className="hidden md:table-cell">{lot.producerShortName}</TableCell>
                      <TableCell>{lot.binCount}</TableCell>
                      <TableCell className="hidden lg:table-cell">{exporterMap[lot.exporterId] || lot.exporterId}</TableCell>
                      <TableCell className="text-right">
                        <Button size="sm" onClick={() => handleStoreClick(lot)}>Almacenar</Button>
                      </TableCell>
                    </TableRow>
                  ))
                ) : (
                  <TableRow><TableCell colSpan={6} className="h-24 text-center">No hay lotes de productor pendientes.</TableCell></TableRow>
                )}
              </TableBody>
            </Table>
          </div>
          <div className="mt-4 md:hidden">
            <ExternalReceptionUploader />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-4 flex items-center justify-between">
          <div className="space-y-1">
            <h3 className="font-semibold">Visualizar Estado de Cámaras</h3>
            <p className="text-sm text-muted-foreground">Muestra u oculta la sección de ocupación de cámaras.</p>
          </div>
          <Switch
            id="show-chamber-status"
            checked={showChamberStatus}
            onCheckedChange={setShowChamberStatus}
          />
        </CardContent>
      </Card>

      {showChamberStatus && (
        <Card>
            <CardHeader className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                <div>
                    <CardTitle>Estado de Cámaras</CardTitle>
                    <CardDescription>Ocupación y distribución de los lotes en las cámaras de frío.</CardDescription>
                </div>
                <div className="flex w-full sm:w-auto items-center justify-between sm:justify-end gap-4">
                    <div className="text-right">
                        <p className="text-sm text-muted-foreground">Peso Neto Total</p>
                        <div className="text-xl sm:text-2xl font-bold">
                            {loading ? <Skeleton className="h-8 w-32" /> : `${totalNetWeightInStock.toLocaleString('es-CL', {maximumFractionDigits: 0})} kg`}
                        </div>
                    </div>
                </div>
            </CardHeader>
            <CardContent>
            <Accordion type="single" collapsible className="w-full">
                {Object.entries(chambersConfig).map(([chamberId, config]) => {
                    const isRow13Enabled = !!chamberSettings?.find(s => s.id === chamberId)?.row13Enabled;
                    const isColsKLEnabled = chamberId === 'CAMARA-3' && !!chamberSettings?.find(s => s.id === chamberId)?.colsKLEnabled;
                    const isColsPQREnabled = chamberId === 'CAMARA-5' && !!chamberSettings?.find(s => s.id === chamberId)?.colsPQREnabled;
                    const isColsPQRSEnabled = chamberId === 'CAMARA-4' && !!chamberSettings?.find(s => s.id === chamberId)?.colsPQRSEnabled;
                    const effectiveConfig = getEffectiveChamberConfig(config, isRow13Enabled, isColsKLEnabled, isColsPQREnabled, isColsPQRSEnabled);
                    const activeRows = isRow13Enabled ? effectiveConfig.rows : effectiveConfig.rows.filter((r: number) => r !== 13 && r !== 14 && r !== 15);
                    const currentColorMode: OtherClientColorMode = chamberColorModes[chamberId] || 'lote';
                    const chamberAllItems = Object.values(storedItemsByChamber[chamberId] || {}).flat();
                    const otherSmallClientItems = chamberAllItems.filter(isSmallOtherClientItem);
                    const otherClientColorMap = buildOtherClientColorMap(
                      otherSmallClientItems.map(i => getItemColorKey(i, currentColorMode))
                    );
                    const resolveItemColor = (item: StoredItem) => {
                      const key = getItemColorKey(item, currentColorMode);
                      return isSmallOtherClientItem(item)
                        ? (otherClientColorMap.get(key) || getOtherClientFallbackColor(key))
                        : getColorForLot(key);
                    };
                    return (
                        <AccordionItem value={chamberId} key={chamberId}>
                            <div className="flex flex-col sm:flex-row w-full items-start sm:items-center justify-between pr-4">
                                <AccordionTrigger className="hover:no-underline py-4 flex-1">
                                    <span className="text-md sm:text-lg font-semibold">{config.name}</span>
                                </AccordionTrigger>
                                <div className="flex flex-col sm:flex-row items-start sm:items-center gap-2 sm:gap-4 py-2 sm:py-0 w-full sm:w-auto z-10">
                                    <div className="flex items-center gap-2 sm:gap-4">
                                        <ChamberTemperatureInput chamberId={chamberId} />
                                        <div className="flex items-center gap-1.5 ml-2">
                                            <Switch
                                                id={`row13-${chamberId}`}
                                                checked={isRow13Enabled}
                                                onCheckedChange={async (checked) => {
                                                    await setDoc(doc(firestore, 'chamberSettings', chamberId), { row13Enabled: checked }, { merge: true });
                                                }}
                                                className="scale-75 data-[state=checked]:bg-amber-500"
                                            />
                                            <label htmlFor={`row13-${chamberId}`} className="text-[10px] font-black uppercase tracking-wider text-muted-foreground cursor-pointer select-none">
                                                {(chamberId === 'CAMARA-1' || chamberId === 'CAMARA-3' || chamberId === 'CAMARA-4') ? 'Filas 13 a 15' : 'Fila 13 y 14'}
                                            </label>
                                        </div>
                                        {chamberId === 'CAMARA-3' && (
                                            <div className="flex items-center gap-1.5 ml-1">
                                                <Switch
                                                    id={`colsKL-${chamberId}`}
                                                    checked={isColsKLEnabled}
                                                    onCheckedChange={async (checked) => {
                                                        await setDoc(doc(firestore, 'chamberSettings', chamberId), { colsKLEnabled: checked }, { merge: true });
                                                    }}
                                                    className="scale-75 data-[state=checked]:bg-[#004b8d]"
                                                />
                                                <label htmlFor={`colsKL-${chamberId}`} className="text-[10px] font-black uppercase tracking-wider text-muted-foreground cursor-pointer select-none">Col. K y L</label>
                                            </div>
                                        )}
                                        {chamberId === 'CAMARA-4' && (
                                            <div className="flex items-center gap-1.5 ml-1">
                                                <Switch
                                                    id={`colsPQRS-${chamberId}`}
                                                    checked={isColsPQRSEnabled}
                                                    onCheckedChange={async (checked) => {
                                                        await setDoc(doc(firestore, 'chamberSettings', chamberId), { colsPQRSEnabled: checked }, { merge: true });
                                                    }}
                                                    className="scale-75 data-[state=checked]:bg-[#004b8d]"
                                                />
                                                <label htmlFor={`colsPQRS-${chamberId}`} className="text-[10px] font-black uppercase tracking-wider text-muted-foreground cursor-pointer select-none">Col. P, Q, R y S</label>
                                            </div>
                                        )}
                                        {chamberId === 'CAMARA-5' && (
                                            <div className="flex items-center gap-1.5 ml-1">
                                                <Switch
                                                    id={`colsPQR-${chamberId}`}
                                                    checked={isColsPQREnabled}
                                                    onCheckedChange={async (checked) => {
                                                        await setDoc(doc(firestore, 'chamberSettings', chamberId), { colsPQREnabled: checked }, { merge: true });
                                                    }}
                                                    className="scale-75 data-[state=checked]:bg-[#004b8d]"
                                                />
                                                <label htmlFor={`colsPQR-${chamberId}`} className="text-[10px] font-black uppercase tracking-wider text-muted-foreground cursor-pointer select-none">Col. P, Q y R</label>
                                            </div>
                                        )}
                                    </div>
                                    <div className="text-left sm:text-right w-full sm:w-auto">
                                        <p className={cn("font-mono font-semibold text-sm", (chamberOccupancy[chamberId]?.percentage ?? 0) > 50 ? 'text-destructive' : 'text-foreground')}>
                                            {chamberOccupancy[chamberId]?.occupied ?? 0} / {chamberOccupancy[chamberId]?.total ?? 0} Bins Equiv. ({safeFormatQuantity(chamberOccupancy[chamberId]?.percentage ?? 0, 1)}%)
                                            {chamberOccupancy[chamberId]?.pallets ? ` // ${chamberOccupancy[chamberId].pallets} Pallet${chamberOccupancy[chamberId].pallets > 1 ? 's' : ''}` : ''}
                                        </p>
                                        <Progress value={chamberOccupancy[chamberId]?.percentage ?? 0} className="w-full sm:w-48 h-2 mt-1" />
                                    </div>
                                </div>
                            </div>
                            <AccordionContent>
                                <div className="p-2 sm:p-4 bg-muted/50 rounded-b-lg border border-t-0">
                                    {(otherSmallClientItems.length > 0 || isMaestro) && (
                                        <div className="flex flex-wrap items-center justify-end gap-2 sm:gap-3 mb-3">
                                            {otherSmallClientItems.length > 0 && (
                                                <div className="flex items-center gap-2 bg-background/90 border rounded-lg px-2.5 py-1 shadow-xs">
                                                    <span className="text-[10px] font-black uppercase tracking-wider text-muted-foreground select-none">
                                                        Visualización:
                                                    </span>
                                                    <div className="inline-flex items-center gap-0.5 rounded-md bg-muted p-0.5" role="group" aria-label={`Modo de color ${config.name}`}>
                                                        {OTHER_CLIENT_COLOR_MODES.map((mode) => {
                                                            const active = currentColorMode === mode.value;
                                                            return (
                                                                <button
                                                                    key={mode.value}
                                                                    type="button"
                                                                    aria-pressed={active}
                                                                    onClick={() =>
                                                                        setChamberColorModes(prev => ({ ...prev, [chamberId]: mode.value }))
                                                                    }
                                                                    className={cn(
                                                                        "px-2.5 py-1 text-xs font-semibold rounded-sm transition-colors cursor-pointer",
                                                                        active
                                                                            ? "bg-[#004b8d] text-white shadow-xs"
                                                                            : "text-muted-foreground hover:text-foreground"
                                                                    )}
                                                                >
                                                                    {mode.label}
                                                                </button>
                                                            );
                                                        })}
                                                    </div>
                                                </div>
                                            )}
                                            {isMaestro && (
                                                <AlertDialog>
                                                    <AlertDialogTrigger asChild>
                                                        <Button variant="destructive" size="sm">
                                                            <Trash2 className="mr-2 h-4 w-4" />
                                                            Limpiar Stock Cámara
                                                        </Button>
                                                    </AlertDialogTrigger>
                                                    <AlertDialogContent>
                                                        <AlertDialogHeader>
                                                            <AlertDialogTitle>¿Está seguro de limpiar el stock de la {config.name}?</AlertDialogTitle>
                                                            <AlertDialogDescription>
                                                            Esta acción eliminará permanentemente todos los lotes almacenados en esta cámara (productores y clientes). Esta acción no se puede deshacer.
                                                            </AlertDialogDescription>
                                                        </AlertDialogHeader>
                                                        <AlertDialogFooter>
                                                            <AlertDialogCancel>Cancelar</AlertDialogCancel>
                                                            <AlertDialogAction onClick={() => handleClearChamberStock(chamberId)} className="bg-destructive hover:bg-destructive/90">
                                                            Sí, Limpiar Cámara
                                                            </AlertDialogAction>
                                                        </AlertDialogFooter>
                                                    </AlertDialogContent>
                                                </AlertDialog>
                                            )}
                                        </div>
                                    )}
                                    {(() => {
                                        const chamberCoords = Object.values(storedItemsByChamber[chamberId] || {});
                                        const vitafoodItemsInChamber = chamberCoords.flat().filter(i => isVitafoodOrPackagingItemStatic(i));
                                        if (vitafoodItemsInChamber.length === 0) return null;

                                        const uniqueProducts = new Map<string, { key: string; name: string; description?: string; color: string; count: number }>();
                                        vitafoodItemsInChamber.forEach(item => {
                                            const key = getItemColorKey(item);
                                            const rawName = item.productName || item.varietyOrProduct || '';
                                            const name = formatVitafoodMaterialLabel(item.productCode || item.displayId, rawName);
                                            const color = getColorForLot(key);
                                            if (!uniqueProducts.has(key)) {
                                                uniqueProducts.set(key, { key, name, description: rawName, color, count: 1 });
                                            } else {
                                                uniqueProducts.get(key)!.count += 1;
                                            }
                                        });
                                        const productList = Array.from(uniqueProducts.values());

                                        return (
                                            <div className="mb-3 p-2.5 bg-background/90 rounded-lg border shadow-xs flex flex-wrap items-center gap-2">
                                                <span className="text-[10px] font-black uppercase tracking-wider text-muted-foreground mr-1">
                                                    Códigos de Producto ({productList.length}):
                                                </span>
                                                {productList.map(prod => (
                                                    <div key={prod.key} className="flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs font-semibold bg-muted/40">
                                                        <span className="w-3 h-3 rounded-full shrink-0 shadow-xs border border-black/20" style={{ backgroundColor: prod.color }} />
                                                        <span className="truncate max-w-[220px]" title={prod.description && prod.description !== prod.name ? `${prod.name} — ${prod.description}` : prod.name}>{prod.name}</span>
                                                        <span className="text-[10px] text-muted-foreground font-mono">({prod.count} {prod.count === 1 ? 'pallet' : 'pallets'})</span>
                                                    </div>
                                                ))}
                                            </div>
                                        );
                                    })()}
                                    {(() => {
                                        const chamberCoords = Object.values(storedItemsByChamber[chamberId] || {});
                                        const olmueItemsInChamber = chamberCoords.flat().filter(i => (isOlmue(i.ownerName) || isOlmue(i.exporterId)) && i.type === 'otherFruit');
                                        if (olmueItemsInChamber.length === 0) return null;

                                        const uniqueDocs = new Map<string, { key: string; docName: string; variety?: string; color: string; count: number }>();
                                        olmueItemsInChamber.forEach(item => {
                                            const key = getItemColorKey(item);
                                            const docName = item.documentNumber || item.document || 'S/N';
                                            const color = getColorForLot(key);
                                            if (!uniqueDocs.has(key)) {
                                                uniqueDocs.set(key, { key, docName, variety: item.variety, color, count: item.quantity });
                                            } else {
                                                uniqueDocs.get(key)!.count += item.quantity;
                                            }
                                        });
                                        const docList = Array.from(uniqueDocs.values());

                                        return (
                                            <div className="mb-3 p-2.5 bg-background/90 rounded-lg border border-emerald-500/20 shadow-xs flex flex-wrap items-center gap-2">
                                                <span className="text-[10px] font-black uppercase tracking-wider text-emerald-700 dark:text-emerald-400 mr-1 flex items-center gap-1.5">
                                                    <span className="w-2 h-2 rounded-full bg-emerald-600 animate-pulse" />
                                                    Recepciones Olmué ({docList.length}):
                                                </span>
                                                {docList.map(docItem => (
                                                    <div key={docItem.key} className="flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs font-semibold bg-muted/40">
                                                        <span className="w-3 h-3 rounded-full shrink-0 shadow-xs border border-black/20" style={{ backgroundColor: docItem.color }} />
                                                        <span className="font-mono">Doc: {docItem.docName}</span>
                                                        {docItem.variety && <span className="text-[10px] text-muted-foreground font-normal">({docItem.variety})</span>}
                                                        <span className="text-[10px] text-muted-foreground font-mono">({docItem.count} {docItem.count === 1 ? 'pallet' : 'pallets'})</span>
                                                    </div>
                                                ))}
                                            </div>
                                        );
                                    })()}
                                    {(() => {
                                        if (otherSmallClientItems.length === 0) return null;

                                        const uniqueGroups = new Map<string, {
                                            key: string;
                                            primaryLabel: string;
                                            secondaryLabel?: string;
                                            color: string;
                                            count: number;
                                            unit: string;
                                        }>();

                                        otherSmallClientItems.forEach(item => {
                                            const key = getItemColorKey(item, currentColorMode);
                                            const color = resolveItemColor(item);
                                            let primaryLabel = '';
                                            let secondaryLabel: string | undefined;

                                            if (currentColorMode === 'cliente') {
                                                primaryLabel = item.ownerName || 'Socio';
                                                if (item.exporterId && item.exporterId.trim().toUpperCase() !== (item.ownerName || '').trim().toUpperCase()) {
                                                    secondaryLabel = item.exporterId.trim();
                                                }
                                            } else if (currentColorMode === 'variedad') {
                                                primaryLabel = item.varietyOrProduct || item.productName || item.variety || item.productCode || 'Sin Producto';
                                            } else {
                                                const lotId = item.clientLotId?.trim();
                                                const docRef = (item.documentNumber || item.document || '').trim();
                                                primaryLabel = lotId ? `Lote: ${lotId}` : `Doc: ${docRef || 'S/N'}`;
                                                secondaryLabel = item.ownerName || undefined;
                                            }

                                            if (!uniqueGroups.has(key)) {
                                                uniqueGroups.set(key, {
                                                    key,
                                                    primaryLabel,
                                                    secondaryLabel,
                                                    color,
                                                    count: item.quantity,
                                                    unit: item.unit,
                                                });
                                            } else {
                                                uniqueGroups.get(key)!.count += item.quantity;
                                            }
                                        });

                                        const entries = Array.from(uniqueGroups.values());
                                        const legendTitle =
                                            currentColorMode === 'cliente'
                                                ? `Otros Clientes · Cliente (${entries.length}):`
                                                : currentColorMode === 'variedad'
                                                    ? `Otros Clientes · Variedad (${entries.length}):`
                                                    : `Otros Clientes · Lote (${entries.length}):`;

                                        return (
                                            <div className="mb-3 p-2.5 bg-background/90 rounded-lg border shadow-xs flex flex-wrap items-center gap-2 max-h-24 overflow-y-auto">
                                                <span className="text-[10px] font-black uppercase tracking-wider text-muted-foreground mr-1">
                                                    {legendTitle}
                                                </span>
                                                {entries.map(entry => (
                                                    <div key={entry.key} className="flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs font-semibold bg-muted/40">
                                                        <span className="w-3 h-3 rounded-full shrink-0 shadow-xs border border-black/20" style={{ backgroundColor: entry.color }} />
                                                        <span className="truncate max-w-[200px]" title={entry.primaryLabel}>{entry.primaryLabel}</span>
                                                        {entry.secondaryLabel && (
                                                            <span className={cn("text-[10px] text-muted-foreground", currentColorMode === 'cliente' ? "font-mono" : "font-normal")}>
                                                                {currentColorMode === 'cliente' ? `(${entry.secondaryLabel})` : `(${entry.secondaryLabel})`}
                                                            </span>
                                                        )}
                                                        <span className="text-[10px] text-muted-foreground font-mono">
                                                            ({entry.count} {entry.unit.toLowerCase()})
                                                        </span>
                                                    </div>
                                                ))}
                                            </div>
                                        );
                                    })()}
                                    <div className="overflow-x-auto">
                                        <div className="grid gap-1" style={{ 
                                            gridTemplateRows: `repeat(${activeRows.length}, minmax(0, 1fr))`,
                                            gridAutoFlow: 'column'
                                        }}>
                                            {effectiveConfig.columns.map((col: any, colIdx: number) =>
                                                activeRows.map((row: number, rowIdx: number) => {
                                            const coord = `${col.name}${row}`;
                                            const itemsInCoord = storedItemsByChamber[chamberId]?.[coord] || [];
                                          const isOccupied = itemsInCoord.length > 0;
                                        
                                          const totalBins = itemsInCoord.filter(i => i.unit === 'Bins').reduce((s, i) => s + i.quantity, 0);
                                          const totalPallets = itemsInCoord.filter(i => i.unit === 'Pallets').reduce((s, i) => s + (isVitafoodOrPackaging(i) ? 1 : i.quantity), 0);
                                          const totalNetWeight = itemsInCoord.reduce((sum, i) => sum + (i.quantity * (i.netWeightPerBin || 0)), 0);
                                          const clientLotIds = Array.from(new Set(itemsInCoord.map(i => i.clientLotId).filter(Boolean)));
                                          const uniquePalletIds = Array.from(new Set(itemsInCoord.map(i => i.palletId || i.containerId).filter(Boolean)));
                                        
                                          const firstItem = isOccupied ? itemsInCoord[0] : null;
                                          
                                          // Dynamic capacity lookup
                                          const clientName = firstItem?.ownerName || '';
                                          const clientConfig = (clientConfigs || []).find(c => c.clientName.toUpperCase() === clientName.toUpperCase());
                                          const otherClient = (otherClients || []).find(c => c.name.toUpperCase() === clientName.toUpperCase() || c.clientId === firstItem?.exporterId);
                                          const isFC = clientName.toUpperCase() === 'FALL CREEK';
                                          const isPkg = isVitafoodOrPackaging(firstItem);
                                          const defaultBins = isFC ? 9 : 6;
                                          const defaultPallets = isPkg ? 4 : 3;
                                          const coordCapacity = clientConfig 
                                            ? (firstItem?.unit === 'Pallets' ? (clientConfig.palletsPerCoordinate ?? otherClient?.palletsPerCoordinate ?? defaultPallets) : (clientConfig.binsPerCoordinate ?? otherClient?.binsPerCoordinate ?? defaultBins))
                                            : (firstItem?.unit === 'Pallets' ? (otherClient?.palletsPerCoordinate && otherClient.palletsPerCoordinate > 0 ? otherClient.palletsPerCoordinate : defaultPallets) : defaultBins);
     
                                          const occupancyPercentage = isOccupied ? (totalBins + totalPallets) / coordCapacity * 100 : 0;

                                          const uniqueLotIds = Array.from(new Set(itemsInCoord.map(item => `${item.type}-${item.lotIdForColor}`)));
                                          const uniqueColorKeys = Array.from(new Set(itemsInCoord.map(item => getItemColorKey(item, currentColorMode))));
                                          const isMixed = uniqueColorKeys.length > 1;

                                          let cellStyle: React.CSSProperties = {};
                                          let progressStyle: React.CSSProperties = {};

                                          if (isOccupied && firstItem) {
                                              if (!isMixed) {
                                                  const color = resolveItemColor(firstItem);
                                                  cellStyle = {
                                                      '--lot-color': color,
                                                      '--lot-color-border': hslToHsla(color, 0.7),
                                                      '--lot-color-bg': hslToHsla(color, 0.28),
                                                      borderColor: hslToHsla(color, 0.7),
                                                  } as React.CSSProperties;
                                                  progressStyle = {
                                                      backgroundColor: hslToHsla(color, 0.5),
                                                      right: `${Math.max(0, 100 - occupancyPercentage)}%`,
                                                  };
                                              } else {
                                                  // Group quantities by color key to calculate relative slice percentages
                                                  const lotQuantities = uniqueColorKeys.map(colorKey => {
                                                      const itemsForLot = itemsInCoord.filter(item => getItemColorKey(item, currentColorMode) === colorKey);
                                                      const totalQty = itemsForLot.reduce((sum, item) => sum + item.quantity, 0);
                                                      return { lotId: colorKey, quantity: totalQty, color: resolveItemColor(itemsForLot[0]) };
                                                  });
                                                  // Sort alphabetically to maintain stable color slice ordering
                                                  lotQuantities.sort((a, b) => safeStringCompare(a.lotId, b.lotId));
                                                  const totalCoordQuantity = lotQuantities.reduce((sum, l) => sum + l.quantity, 0);

                                                  let accumulatedPct = 0;
                                                  const bgGradients: string[] = [];
                                                  const progGradients: string[] = [];

                                                  lotQuantities.forEach((l) => {
                                                      const share = totalCoordQuantity > 0 ? (l.quantity / totalCoordQuantity) * 100 : 0;
                                                      const start = Math.round(accumulatedPct);
                                                      accumulatedPct += share;
                                                      const end = Math.round(accumulatedPct);

                                                      const colorBg = hslToHsla(l.color, 0.28);
                                                      const colorProg = hslToHsla(l.color, 0.55);

                                                      bgGradients.push(`${colorBg} ${start}%, ${colorBg} ${end}%`);
                                                      progGradients.push(`${colorProg} ${start}%, ${colorProg} ${end}%`);
                                                  });

                                                  cellStyle = {
                                                      backgroundImage: `linear-gradient(135deg, ${bgGradients.join(', ')})`,
                                                      '--lot-color-border': hslToHsla(lotQuantities[0].color, 0.75),
                                                      '--lot-color-bg': 'transparent',
                                                      borderColor: hslToHsla(lotQuantities[0].color, 0.75),
                                                  } as React.CSSProperties;
                                                  progressStyle = {
                                                      backgroundImage: `linear-gradient(135deg, ${progGradients.join(', ')})`,
                                                      right: `${Math.max(0, 100 - occupancyPercentage)}%`,
                                                  };
                                              }
                                          }
    
                                           const allowedComodinCols = getAllowedComodinCols(chamberId, isColsKLEnabled, isColsPQREnabled, isColsPQRSEnabled);
                                           const isPermanentlyBlocked = (row === 13 || row === 14 || row === 15) && !allowedComodinCols.includes(col.name);
                                          const isComodinRow = row === 13 || row === 14 || row === 15;

                                          return (
                                              <Popover key={coord}>
                                              <PopoverTrigger asChild disabled={isPermanentlyBlocked}>
                                                  <div 
                                                  className={cn("h-12 w-full min-w-[60px] rounded border-2 flex items-center justify-center text-xs font-mono relative overflow-hidden",
                                                      isPermanentlyBlocked 
                                                        ? 'bg-muted/10 border-muted-foreground/10 text-muted-foreground/30 pointer-events-none select-none' 
                                                        : (isOccupied ? 'border-[var(--lot-color-border)] bg-[var(--lot-color-bg)] cursor-pointer' : 'bg-background border-dashed cursor-pointer'),
                                                      !isPermanentlyBlocked && isComodinRow && "border-amber-500/40"
                                                  )}
                                                  style={isPermanentlyBlocked ? {} : cellStyle}
                                                  >
                                                  {!isPermanentlyBlocked && (
                                                      <div className="absolute bottom-0 left-0 top-0 transition-all duration-300" style={progressStyle} />
                                                  )}
                                                  {!isPermanentlyBlocked && isComodinRow && (
                                                      <div className="absolute inset-0 bg-repeat bg-[length:12px_12px] opacity-25 z-0 pointer-events-none" style={{backgroundImage: "repeating-linear-gradient(-45deg, #f59e0b, #f59e0b 1px, transparent 1px, transparent 6px)"}} />
                                                  )}
                                                  {renderVarietyBorders(chamberId, colIdx, rowIdx, effectiveConfig)}
                                                  <span className="relative z-10 font-semibold">{coord}</span>
                                                  {isMixed && (
                                                      <div className="absolute top-0.5 right-1 z-20 bg-black/60 rounded px-0.5 text-[8px] font-black text-amber-500 leading-none shadow-[0_0_2px_rgba(0,0,0,0.5)]">
                                                          ⚠
                                                      </div>
                                                  )}
                                                  {!isPermanentlyBlocked && isComodinRow && (
                                                      <div className="absolute top-0.5 left-1 z-20 bg-amber-500 text-white rounded px-0.5 text-[8px] font-black leading-none shadow-[0_0_2px_rgba(0,0,0,0.5)]">
                                                          SOS
                                                      </div>
                                                  )}
                                                  </div>
                                              </PopoverTrigger>
                                              {isOccupied && (
                                                  <PopoverContent className="p-4 w-60 sm:w-64" side="bottom" align="center">
                                                   <div className="space-y-2">
                                                       <div className="border-b pb-1 flex justify-between items-start">
                                                           <div>
                                                               <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Ubicación {coord}</p>
                                                               <div className="flex items-center gap-1.5 mt-0.5">
                                                                    {firstItem && (
                                                                        <span 
                                                                            className="w-2.5 h-2.5 rounded-full shrink-0 border border-black/20 inline-block shadow-xs" 
                                                                            style={{ backgroundColor: resolveItemColor(firstItem) }} 
                                                                        />
                                                                    )}
                                                                    <p className="text-sm font-semibold truncate">
                                                                        {uniqueLotIds.length > 1 
                                                                            ? (isVitafoodOrPackaging(firstItem) && uniquePalletIds.length > 0 
                                                                                ? `UMP: ${uniquePalletIds.join(', ')}` 
                                                                                : 'Lotes Mezclados') 
                                                                            : firstItem?.type === 'producerLot' 
                                                                                ? `Lote: ${firstItem?.displayId}` 
                                                                                : isVitafoodOrPackaging(firstItem) 
                                                                                    ? `UMP: ${uniquePalletIds.join(', ') || firstItem?.palletId || firstItem?.containerId || '-'}` 
                                                                                    : `Documento: ${firstItem?.document || '-'}`
                                                                        }
                                                                    </p>
                                                                </div>
                                                           </div>
                                                           {uniqueLotIds.length === 1 && (() => {
                                                               const canEdit = firstItem?.type === 'otherFruit' && firstItem?.ownerName?.toUpperCase() !== 'FALL CREEK';
                                                               if (canEdit) {
                                                                   return (
                                                                       <Button 
                                                                           variant="ghost" 
                                                                           size="icon" 
                                                                           className="h-7 w-7 text-muted-foreground hover:text-primary shrink-0" 
                                                                           onClick={() => handleEditObservationClick(firstItem)}
                                                                       >
                                                                           <Pencil className="h-3.5 w-3.5" />
                                                                       </Button>
                                                                   );
                                                               }
                                                               return null;
                                                           })()}
                                                       </div>

                                                       {uniqueLotIds.length > 1 ? (
                                                           <div className="space-y-3">
                                                               <p className="text-xs font-bold text-amber-500 flex items-center gap-1">
                                                                   <span>⚠ Contiene {uniqueLotIds.length} lotes</span>
                                                               </p>
                                                               <div className="space-y-2 max-h-36 overflow-y-auto">
                                                                   {itemsInCoord.map((item, idx) => {
                                                                        const canEditObs = item.type === 'otherFruit' && item.ownerName?.toUpperCase() !== 'FALL CREEK';
                                                                        const itemColor = resolveItemColor(item);
                                                                        return (
                                                                            <div key={idx} className="text-xs border-b border-dashed pb-1.5 last:border-0 last:pb-0">
                                                                                <div className="flex justify-between items-center">
                                                                                    <span className="font-bold flex items-center gap-1.5">
                                                                                        <span 
                                                                                            className="w-2.5 h-2.5 rounded-full shrink-0 border border-black/20 inline-block shadow-xs" 
                                                                                            style={{ backgroundColor: itemColor }} 
                                                                                        />
                                                                                        {item.type === 'producerLot' 
                                                                                            ? `Lote: ${item.displayId}` 
                                                                                            : isVitafoodOrPackaging(item) 
                                                                                                ? `UMP: ${item.palletId || item.containerId || item.document || '-'}` 
                                                                                                : `Doc: ${item.document || '-'}`}
                                                                                    </span>
                                                                                    <div className="flex items-center gap-1.5">
                                                                                        <Badge variant="outline" className="h-4 text-[9px] px-1 bg-primary/5 text-primary border-primary/20">
                                                                                            {isVitafoodOrPackaging(item) ? `1 Pallet (${item.quantity} UN)` : `${item.quantity} ${item.unit}`}
                                                                                        </Badge>
                                                                                        {canEditObs && (
                                                                                            <Button 
                                                                                                variant="ghost" 
                                                                                                size="icon" 
                                                                                                className="h-5 w-5 text-muted-foreground hover:text-primary p-0 shrink-0" 
                                                                                                onClick={() => handleEditObservationClick(item)}
                                                                                            >
                                                                                                <Pencil className="h-3 w-3" />
                                                                                            </Button>
                                                                                        )}
                                                                                    </div>
                                                                                </div>
                                                                                <p className="text-muted-foreground mt-0.5">{item.ownerName} - {item.varietyOrProduct}</p>
                                                                                {item.clientLotId && <p className="text-muted-foreground font-mono text-[9px]">Lote Cliente: {item.clientLotId}</p>}
                                                                                {item.observation && (
                                                                                    <div className="flex items-center gap-1.5 mt-0.5">
                                                                                        <p className="text-muted-foreground italic text-[10px]">Obs: {item.observation}</p>
                                                                                    </div>
                                                                                )}
                                                                            </div>
                                                                        );
                                                                    })}
                                                               </div>
                                                           </div>
                                                       ) : (
                                                           <>
                                                               {firstItem && (
                                                                   <div className="text-xs space-y-1">
                                                                       {isFC ? (
                                                                           <>
                                                                               <p>Cliente: {firstItem.ownerName}</p>
                                                                               <p>Pallet Log: {firstItem.document || '-'}</p>
                                                                               <p>Pallet ID: <span className="font-mono">{uniquePalletIds.join(', ') || '-'}</span></p>
                                                                               <p>Variedad: {firstItem.varietyOrProduct}</p>
                                                                               <p>Documento: {firstItem.documentNumber || '-'}</p>
                                                                           </>
                                                                       ) : (
                                                                           <>
                                                                               <p>
                                                                               {firstItem.type === 'producerLot' ? `Productor: ${firstItem.ownerName}` : `Cliente: ${firstItem.ownerName}`}
                                                                               </p>
                                                                               {firstItem.type === 'otherFruit' && (
                                                                                   <p>Documento: {firstItem.document || '-'}</p>
                                                                               )}
                                                                               {clientLotIds.length > 0 && (
                                                                               <p>Lote Cliente: <span className="font-mono">{clientLotIds.join(', ')}</span></p>
                                                                               )}
                                                                               <p>Producto: {firstItem.varietyOrProduct}</p>
                                                                           </>
                                                                       )}
                                                                       {firstItem.observation && (
                                                                           <div className="flex items-center gap-1.5 mt-0.5">
                                                                               <p className="text-muted-foreground italic text-xs">Obs: {firstItem.observation}</p>
                                                                           </div>
                                                                       )}
                                                                   </div>
                                                               )}
                                                           </>
                                                       )}

                                                      <div className="grid grid-cols-2 gap-x-4 pt-1 text-xs font-semibold border-t">
                                                          <p>Bins: {totalBins}</p>
                                                          <p>Pallets: {totalPallets}</p>
                                                           {totalNetWeight > 0 && <p className="col-span-2 mt-0.5">Peso Neto: {safeFormatQuantity(totalNetWeight, 1)} kg</p>}
                                                      </div>
                                                      <Button size="sm" className="w-full mt-2" onClick={() => handleRelocateClick(chamberId, coord)}>Reubicar</Button>
                                                    </div>
                                                  </PopoverContent>
                                              )}
                                              </Popover>
                                          );
                                          })
                                        )}
                                    </div>
                                </div>
                            </div>
                        </AccordionContent>
                    </AccordionItem>
                );
            })}
        </Accordion>
            </CardContent>
        </Card>
      )}

      {lotToStore && (
        <StoreInChamberDialog
            lot={lotToStore}
            open={isStoreDialogOpen}
            onOpenChange={setStoreDialogOpen}
            onStore={handleStoreInChamber}
            allChamberLots={allLotsInChambers.filter(l => l.status === 'Almacenado')}
            allOtherFruitReceptions={otherFruitReceptions || []}
        />
      )}

      {coordToRelocate && (
        <RelocateLotDialog
            open={isRelocateDialogOpen}
            onOpenChange={setRelocateDialogOpen}
            onRelocate={handleRelocate}
            sourceChamberId={coordToRelocate.chamberId}
            sourceCoordinate={coordToRelocate.coordinate}
            lotsInCoordinate={lotsInCoordToRelocate}
            allChamberLots={allLotsInChambers.filter(l => l.status === 'Almacenado')}
            allOtherFruitReceptions={otherFruitReceptions || []}
            clientConfigs={clientConfigs || []}
            exporters={exporters || []}
        />
      )}

      {editingItem && (
        <Dialog open={!!editingItem} onOpenChange={(open) => !open && setEditingItem(null)}>
          <DialogContent className="sm:max-w-[425px]">
            <DialogHeader>
              <DialogTitle>Editar Información del Lote</DialogTitle>
              <DialogDescription>
                Modifique la información del lote de <span className="font-semibold">{editingItem.ownerName}</span> en la ubicación <span className="font-mono font-semibold">{editingItem.coordinate}</span>.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4 py-4">
              <div className="space-y-2">
                <Label htmlFor="edit-document">Documento</Label>
                <Input
                  id="edit-document"
                  value={docText}
                  onChange={(e) => setDocText(e.target.value)}
                  placeholder="Ingrese el número de documento..."
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="edit-product">Producto</Label>
                {loadingProducts ? (
                  <div className="text-xs text-muted-foreground">Cargando productos del cliente...</div>
                ) : (
                  <Select value={selectedProductCode} onValueChange={setSelectedProductCode}>
                    <SelectTrigger id="edit-product">
                      <SelectValue placeholder="Seleccione un producto..." />
                    </SelectTrigger>
                    <SelectContent>
                      {clientProducts.map((prod) => (
                        <SelectItem key={prod.id || prod.code} value={prod.code}>
                          {prod.name}
                        </SelectItem>
                      ))}
                      {!clientProducts.some(p => p.code === selectedProductCode) && editingItem.varietyOrProduct && (
                        <SelectItem value={selectedProductCode}>
                          {editingItem.varietyOrProduct}
                        </SelectItem>
                      )}
                    </SelectContent>
                  </Select>
                )}
              </div>

              <div className="space-y-2">
                <Label htmlFor="edit-observation">Observación</Label>
                <Input
                  id="edit-observation"
                  value={obsText}
                  onChange={(e) => setObsText(e.target.value)}
                  placeholder="Escriba la observación..."
                  maxLength={100}
                />
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setEditingItem(null)} disabled={isSavingObs}>
                Cancelar
              </Button>
              <Button onClick={handleSaveObservation} disabled={isSavingObs}>
                {isSavingObs ? 'Guardando...' : 'Guardar'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
