'use client';

import * as React from 'react';
import { z } from 'zod';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter, DialogClose } from '@/components/ui/dialog';
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Button } from '@/components/ui/button';
import type { ChamberLot, OtherFruitReception } from '@/lib/types';
import { chambersConfig } from '@/lib/chambers-config';
import { useToast } from '@/hooks/use-toast';
import { useFirestoreCollection } from '@/hooks/use-firestore-collection';
import { naturalSort, getEffectiveChamberConfig, cn } from '@/lib/utils';
import { isFallCreek, isVitafood, isPackaging, binsPerUnit } from '@/lib/clients';
import { computeChamberSanitaryMap, checkSanitaryCompatibility } from '@/lib/sanitary';
import type { ClientStorageConfig } from '@/lib/types';

// This will represent a single, located item from an OtherFruitReception
interface StoredOtherFruitItem {
    id: string; // receptionId_itemIndex
    receptionId: string;
    itemIndex: number;
    clientName: string;
    productName: string;
    quantity: number;
    unit: 'Bins' | 'Pallets';
    location: {
        chamberId: string;
        coordinate: string;
    }
}

interface RelocateOtherFruitDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRelocate: (data: { targetChamberId: string; targetCoordinate: string }) => void;
  item: StoredOtherFruitItem | null;
  allChamberLots: ChamberLot[];
  allOtherFruitReceptions: OtherFruitReception[];
  clientConfigs: ClientStorageConfig[];
}

const relocateSchema = z.object({
  targetChamberId: z.string({ required_error: 'Debe seleccionar una cámara de destino.' }),
  targetCoordinate: z.string({ required_error: 'Debe seleccionar una coordenada de destino.' }),
});

type RelocateFormValues = z.infer<typeof relocateSchema>;

export function RelocateOtherFruitDialog({
  open,
  onOpenChange,
  onRelocate,
  item,
  allChamberLots,
  allOtherFruitReceptions,
  clientConfigs,
}: RelocateOtherFruitDialogProps) {
  const { toast } = useToast();
  const { data: chamberSettings } = useFirestoreCollection<{ id: string; row13Enabled?: boolean; colsKLEnabled?: boolean; colsPQREnabled?: boolean; colsPQRSEnabled?: boolean }>('chamberSettings');
  const form = useForm<RelocateFormValues>({
    resolver: zodResolver(relocateSchema),
    defaultValues: {
      targetChamberId: undefined,
      targetCoordinate: undefined,
    },
  });
  
  const targetChamberId = form.watch('targetChamberId');

  const isItemPackaging = Boolean(
    isPackaging(item) ||
    item?.clientName?.toUpperCase().includes('VITAFOOD') ||
    item?.clientName?.toUpperCase().includes('EMBALAJE')
  );

  const chamberSanitaryMap = React.useMemo(() => {
    return computeChamberSanitaryMap(allChamberLots, allOtherFruitReceptions);
  }, [allChamberLots, allOtherFruitReceptions]);

  const { availableCoordinates } = React.useMemo(() => {
    if (!targetChamberId) return { availableCoordinates: [] };

    // Regla de Inocuidad bidireccional
    const check = checkSanitaryCompatibility(
      targetChamberId,
      isItemPackaging ? 'packaging' : 'fruit',
      chamberSanitaryMap
    );
    if (check.isIncompatible) return { availableCoordinates: [] };

    const rawChamberConfig = chambersConfig[targetChamberId];
    if (!rawChamberConfig) return { availableCoordinates: [] };

    const chamberSetting = chamberSettings?.find(s => s.id === targetChamberId);
    const chamberConfig = getEffectiveChamberConfig(rawChamberConfig, chamberSetting);

    let allPossibleCoords = chamberConfig.columns
        .flatMap(col => chamberConfig.rows.map(row => `${col.name}${row}`))
        .filter(coord => !chamberConfig.blocked?.includes(coord))
        .sort(naturalSort);

    // 1. Calculate current occupancy for all coordinates in target chamber
    const occupancyMap = new Map<string, { quantity: number; ownerName: string }>();
    
    allChamberLots.forEach(lot => {
      if (lot.status === 'Almacenado' && lot.chamberId === targetChamberId && lot.coordinate) {
        const current = occupancyMap.get(lot.coordinate) || { quantity: 0, ownerName: lot.producerShortName };
        occupancyMap.set(lot.coordinate, { 
            quantity: current.quantity + lot.binCount, 
            ownerName: lot.producerShortName 
        });
      }
    });

    allOtherFruitReceptions.forEach(reception => {
        (reception.items || []).forEach(it => {
            if(it.status === 'Almacenado' && it.storageLocation?.chamberId === targetChamberId && it.storageLocation.coordinate) {
                const current = occupancyMap.get(it.storageLocation.coordinate) || { quantity: 0, ownerName: reception.clientName };
                // Determine units: if it's Fall Creek, 1 pallet = 3 bins.
                const multiplier = binsPerUnit(reception, reception.unit);
                const isRPkg = isVitafood(reception) || reception.clientName?.toUpperCase().includes('EMBALAJE');
                const equivalentUnits = (isRPkg && reception.unit === 'Pallets') ? 1 : (it.quantity * multiplier);

                occupancyMap.set(it.storageLocation.coordinate, { 
                    quantity: current.quantity + equivalentUnits, 
                    ownerName: reception.clientName 
                });
            }
        });
    });

    // 2. Determine quantity to relocate
    if (!item) return { availableCoordinates: [] };
    const multiplier = binsPerUnit(item, item.unit);
    const quantityToRelocate = (isItemPackaging && item.unit === 'Pallets') ? 1 : (item.quantity * multiplier);

    // 3. Filter coordinates by capacity
    const available = allPossibleCoords.filter(coord => {
        // Always exclude source coordinate if moving within the same chamber
        if (targetChamberId === item.location.chamberId && coord === item.location.coordinate) return false;

        const occupancyData = occupancyMap.get(coord);
        const currentOccupancy = occupancyData?.quantity || 0;
        
        // Determine capacity for this coordinate
        const relevantClientName = occupancyData?.ownerName || item.clientName || '';
        const clientConfig = clientConfigs.find(c => c.clientName.toUpperCase() === relevantClientName.toUpperCase());
        
        const defaultCap = isItemPackaging ? 4 : (isFallCreek(relevantClientName) ? (item.unit === 'Pallets' ? 3 : 9) : (item.unit === 'Pallets' ? 3 : 6));
        const capacity = item.unit === 'Pallets' ? (clientConfig?.palletsPerCoordinate ?? defaultCap) : (clientConfig?.binsPerCoordinate ?? defaultCap);

        return (currentOccupancy + quantityToRelocate) <= capacity;
    });

    return { 
        availableCoordinates: available,
    };
  }, [targetChamberId, allChamberLots, allOtherFruitReceptions, item, clientConfigs, chamberSettings]);


  React.useEffect(() => {
    if (open) {
      form.reset({
        targetChamberId: undefined,
        targetCoordinate: undefined,
      });
    }
  }, [open, form]);

  const onSubmit = (values: RelocateFormValues) => {
    if (item && values.targetChamberId === item.location.chamberId && values.targetCoordinate === item.location.coordinate) {
        toast({ variant: 'destructive', title: 'Error', description: 'La ubicación de destino no puede ser la misma que la de origen.'});
        return;
    }
    const check = checkSanitaryCompatibility(
      values.targetChamberId,
      isItemPackaging ? 'packaging' : 'fruit',
      chamberSanitaryMap
    );
    if (check.isIncompatible) {
      toast({
        variant: 'destructive',
        title: 'Incompatibilidad Sanitaria (Inocuidad)',
        description: `Regla de Inocuidad: ${check.reason}. No se permite mezclar fruta con embalajes.`
      });
      return;
    }
    onRelocate(values);
  };

  if (!item) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle>Reubicar Producto</DialogTitle>
          <DialogDescription>
            Mover los {item.quantity} {item.unit} de <span className="font-semibold">{item.productName}</span> de la coordenada <span className="font-mono font-semibold">{item.location.coordinate}</span> en <span className="font-semibold">{chambersConfig[item.location.chamberId]?.name}</span> a una nueva ubicación.
          </DialogDescription>
        </DialogHeader>

        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4 py-4">
            <FormField
              control={form.control}
              name="targetChamberId"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Cámara de Destino</FormLabel>
                  <Select onValueChange={(value) => {
                      field.onChange(value);
                      form.setValue('targetCoordinate', ''); // Reset coordinate on chamber change
                  }} value={field.value}>
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue placeholder="Seleccione una cámara" />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {Object.values(chambersConfig).map(chamber => {
                        const check = checkSanitaryCompatibility(
                          chamber.id,
                          isItemPackaging ? 'packaging' : 'fruit',
                          chamberSanitaryMap
                        );
                        return (
                          <SelectItem key={chamber.id} value={chamber.id} disabled={check.isIncompatible}>
                            <span className={cn(check.isIncompatible && "text-muted-foreground line-through opacity-60")}>
                              {chamber.name}
                            </span>
                            {check.isIncompatible && (
                              <span className="text-[10px] text-destructive ml-1.5 font-bold">
                                ⚠️ [{check.reason}]
                              </span>
                            )}
                          </SelectItem>
                        );
                      })}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="targetCoordinate"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Coordenada de Destino (Solo vacías)</FormLabel>
                  <Select onValueChange={field.onChange} value={field.value} disabled={!targetChamberId || availableCoordinates.length === 0}>
                    <FormControl>
                      <SelectTrigger>
                      <SelectValue placeholder={!targetChamberId ? "Seleccione una cámara primero" : "Seleccione una coordenada"} />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {availableCoordinates.length > 0 ? (
                        availableCoordinates.map(coord => (
                          <SelectItem key={coord} value={coord}>{coord}</SelectItem>
                        ))
                      ) : (
                        <div className="p-4 text-sm text-center text-muted-foreground">No hay coordenadas con capacidad suficiente.</div>
                      )}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />

            <DialogFooter className="pt-4">
              <DialogClose asChild>
                <Button type="button" variant="outline">Cancelar</Button>
              </DialogClose>
              <Button type="submit">Confirmar Reubicación</Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
