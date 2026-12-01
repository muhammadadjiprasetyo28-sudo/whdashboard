import type { UserSession } from './permissions';

export type RmWarehouseBranch = 'Jakarta' | 'Karawang' | 'Semarang';
export type RmWarehouseCode = 'A1' | 'A2' | 'B1' | 'B2' | 'E2';
export type CapacityUnit = 'Kg' | 'Ton' | 'Qty';

export interface RmWarehouseDefinition {
  id: string; // e.g., 'jakarta_a1'
  branch: RmWarehouseBranch;
  warehouseCode: RmWarehouseCode;
  warehouseName: string; // e.g., 'Gudang A1'
  locators: string[];
  defaultUnit: CapacityUnit;
}

export const RM_CAPACITY_BRANCHES: RmWarehouseBranch[] = ['Jakarta', 'Karawang', 'Semarang'];

export const RM_WAREHOUSE_DEFINITIONS: RmWarehouseDefinition[] = [
  // Jakarta
  {
    id: 'jakarta_a1',
    branch: 'Jakarta',
    warehouseCode: 'A1',
    warehouseName: 'Gudang A1',
    locators: ['AMT-JKT A1', 'PID-JKT A1', 'LIT-JKT A1', 'AMT-JKT'],
    defaultUnit: 'Kg',
  },
  {
    id: 'jakarta_a2',
    branch: 'Jakarta',
    warehouseCode: 'A2',
    warehouseName: 'Gudang A2',
    locators: ['AMT-JKT A2', 'PID-JKT A2'],
    defaultUnit: 'Kg',
  },
  {
    id: 'jakarta_b1',
    branch: 'Jakarta',
    warehouseCode: 'B1',
    warehouseName: 'Gudang B1',
    locators: ['AMT-JKT B1', 'AMT-JKT B1 BS', 'PID-JKT B1', 'PRO-JKT B1', 'PID-JKT B1 BS'],
    defaultUnit: 'Kg',
  },
  {
    id: 'jakarta_b2',
    branch: 'Jakarta',
    warehouseCode: 'B2',
    warehouseName: 'Gudang B2',
    locators: ['AMT-JKT B2', 'AMT-JKT B2 BS', 'PID-JKT B2', 'PID-JKT B2 BS'],
    defaultUnit: 'Kg',
  },
  {
    id: 'jakarta_e2',
    branch: 'Jakarta',
    warehouseCode: 'E2',
    warehouseName: 'Gudang E2',
    locators: ['LIT-JKT E2 BS'],
    defaultUnit: 'Kg',
  },

  // Karawang
  {
    id: 'karawang_a1',
    branch: 'Karawang',
    warehouseCode: 'A1',
    warehouseName: 'Gudang A1',
    locators: ['AMT-KRW', 'LIT-KRW A51'],
    defaultUnit: 'Kg',
  },
  {
    id: 'karawang_b1',
    branch: 'Karawang',
    warehouseCode: 'B1',
    warehouseName: 'Gudang B1',
    locators: ['AMT-KRW B1 BS', 'PRK-KRW B1'],
    defaultUnit: 'Kg',
  },

  // Semarang
  {
    id: 'semarang_a1',
    branch: 'Semarang',
    warehouseCode: 'A1',
    warehouseName: 'Gudang A1',
    locators: ['AMT-SMG', 'AMT-SMG A1', 'PRS-SMG A61 BS'],
    defaultUnit: 'Kg',
  },
  {
    id: 'semarang_b1',
    branch: 'Semarang',
    warehouseCode: 'B1',
    warehouseName: 'Gudang B1',
    locators: ['AMT-SMG B1', 'PRS-SMG B61'],
    defaultUnit: 'Kg',
  },
];

export function getRmWarehouseById(id: string): RmWarehouseDefinition | undefined {
  return RM_WAREHOUSE_DEFINITIONS.find((w) => w.id === id);
}

/**
 * Hanya Super Admin (SUPER_ADMIN) dan HQ Admin (HQ) yang diperbolehkan mengubah kapasitas gudang.
 */
export function canEditWarehouseCapacity(
  session?: UserSession,
  activeUsername?: string
): boolean {
  if (session) {
    return session.role === 'SUPER_ADMIN' || session.role === 'HQ';
  }
  const uname = String(activeUsername || '').trim().toLowerCase();
  return uname === 'admin' || uname === 'hq' || uname === 'admin_hq';
}

/**
 * Menu Monitoring Kapasitas Gudang RM tersedia untuk:
 * - Super Admin, HQ Admin, MP, PPIC (bisa lihat 3 cabang: Jakarta, Karawang, Semarang)
 * - Admin Area khusus cabang Jakarta, Karawang, Semarang (read-only)
 */
export function canAccessWarehouseCapacity(
  area: string,
  session?: UserSession,
  activeUsername?: string
): boolean {
  const uname = String(activeUsername || '').trim().toLowerCase();
  const isBlockedOperationalRole =
    session?.role === 'PETUGAS_C3' ||
    session?.role === 'HELPER' ||
    session?.role === 'ADMIN_C3' ||
    ['petugasa5', 'petugasc3', 'helper', 'admina5', 'adminc3'].includes(uname);

  if (isBlockedOperationalRole) {
    return session?.role === 'SUPER_ADMIN';
  }

  if (session) {
    if (['SUPER_ADMIN', 'HQ', 'MP', 'PPIC'].includes(session.role)) {
      return true;
    }
    if (session.role === 'ADMIN_AREA') {
      return RM_CAPACITY_BRANCHES.includes(session.allowedArea as RmWarehouseBranch);
    }
  }

  if (['admin', 'hq', 'admin_hq', 'mp', 'ppic'].includes(uname)) {
    return true;
  }

  return (
    area === 'All Cabang' ||
    area === 'HQ' ||
    RM_CAPACITY_BRANCHES.includes(area as RmWarehouseBranch)
  );
}
