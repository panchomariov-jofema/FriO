import type { Chamber } from './types';

interface ChambersConfig {
    [key: string]: Chamber;
}

export const columns1to3 = [
    { name: 'A', id: 'A' }, { name: 'B', id: 'B' }, { name: 'C', id: 'C' }, { name: 'D', id: 'D' }, 
    { name: 'E', id: 'E' }, { name: 'F', id: 'F' }, { name: 'G', id: 'G' }, { name: 'H', id: 'H' }, 
    { name: 'I', id: 'I' }, { name: 'J', id: 'J' }
];

export const auxColumnsKAndL = [
    { name: 'K', id: 'K' },
    { name: 'L', id: 'L' }
];

export const columnsChamber3WithAux = [
    ...columns1to3,
    ...auxColumnsKAndL
];

export const columns4to6 = [
    { name: 'A', id: 'A' }, { name: 'B', id: 'B' }, { name: 'C', id: 'C' }, { name: 'D', id: 'D' }, 
    { name: 'E', id: 'E' }, { name: 'F', id: 'F' }, { name: 'G', id: 'G' }, { name: 'H', id: 'H' }, 
    { name: 'I', id: 'I' }, { name: 'J', id: 'J' }, { name: 'K', id: 'K' }, { name: 'L', id: 'L' }, 
    { name: 'M', id: 'M' }, { name: 'N', id: 'N' }, { name: 'O', id: 'O' }
];

export const auxColumnsPQR = [
    { name: 'P', id: 'P' },
    { name: 'Q', id: 'Q' },
    { name: 'R', id: 'R' }
];

export const columnsChamber5WithAux = [
    ...columns4to6,
    ...auxColumnsPQR
];

export const auxColumnsPQRS = [
    { name: 'P', id: 'P' },
    { name: 'Q', id: 'Q' },
    { name: 'R', id: 'R' },
    { name: 'S', id: 'S' }
];

export const columnsChamber4WithAux = [
    ...columns4to6,
    ...auxColumnsPQRS
];

const rows = Array.from({ length: 14 }, (_, i) => i + 1);
const rowsChamber4 = Array.from({ length: 15 }, (_, i) => i + 1);

const generateComodinBlocked = (columns: { name: string }[]) => {
    return [
        ...columns.map(c => `${c.name}13`),
        ...columns.map(c => `${c.name}14`)
    ];
};

const generateComodinBlocked4 = (columns: { name: string }[]) => {
    return [
        ...columns.map(c => `${c.name}13`),
        ...columns.map(c => `${c.name}14`),
        ...columns.map(c => `${c.name}15`)
    ];
};

export const getAllowedComodinCols = (
  chamberId: string,
  colsKLEnabled?: boolean,
  colsPQREnabled?: boolean,
  colsPQRSEnabled?: boolean
): string[] => {
  if (chamberId === 'CAMARA-4') {
    return colsPQRSEnabled
      ? ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S']
      : ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O'];
  }
  if (chamberId === 'CAMARA-5') {
    return colsPQREnabled
      ? ['A', 'B', 'C', 'M', 'N', 'O', 'P', 'Q', 'R']
      : ['A', 'B', 'C', 'M', 'N', 'O'];
  }
  const isLargeChamber = ['CAMARA-6'].includes(chamberId);
  if (isLargeChamber) {
    return ['A', 'B', 'C', 'M', 'N', 'O'];
  }
  if (chamberId === 'CAMARA-1') {
    return ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];
  }
  if (chamberId === 'CAMARA-3') {
    return colsKLEnabled 
      ? ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L'] 
      : ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];
  }
  return ['A', 'B', 'C', 'H', 'I', 'J'];
};

const blocked1to3 = generateComodinBlocked(columns1to3);
const blocked3 = generateComodinBlocked4(columns1to3);
const blocked4 = generateComodinBlocked4(columns4to6);
const blocked4to6 = generateComodinBlocked(columns4to6);

export const chambersConfig: ChambersConfig = {
    'CAMARA-1': {
        id: 'CAMARA-1',
        name: 'CÁMARA 1',
        capacity: 800,
        columns: columns1to3,
        rows: rowsChamber4,
        blocked: blocked3,
    },
    'CAMARA-2': {
        id: 'CAMARA-2',
        name: 'CÁMARA 2',
        capacity: 800,
        columns: columns1to3,
        rows,
        blocked: blocked1to3,
    },
    'CAMARA-3': {
        id: 'CAMARA-3',
        name: 'CÁMARA 3',
        capacity: 800,
        columns: columns1to3,
        rows: rowsChamber4,
        blocked: blocked3,
    },
    'CAMARA-4': {
        id: 'CAMARA-4',
        name: 'CÁMARA 4',
        capacity: 1500,
        columns: columns4to6,
        rows: rowsChamber4,
        blocked: blocked4,
    },
    'CAMARA-5': {
        id: 'CAMARA-5',
        name: 'CÁMARA 5',
        capacity: 1500,
        columns: columns4to6,
        rows,
        blocked: blocked4to6,
    },
    'CAMARA-6': {
        id: 'CAMARA-6',
        name: 'CÁMARA 6',
        capacity: 1500,
        columns: columns4to6,
        rows,
        blocked: blocked4to6,
    },
};

// Asignación de cámaras exclusivas por ID de exportador
export const exporterChamberAssignments: Record<string, string[]> = {
  'SUBSOLE': ['CAMARA-2', 'CAMARA-3'],
  'MEYER': ['CAMARA-3', 'CAMARA-6'],
  'BLOSSOM': ['CAMARA-3', 'CAMARA-5'],
};
