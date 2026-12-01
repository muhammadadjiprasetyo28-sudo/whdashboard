import {
  collection,
  doc,
  getDocs,
  setDoc,
  getDocFromServer,
} from 'firebase/firestore';
import { db, auth } from './firebase';
import { fetchAndParseCSV } from './csvCache';
import { parseBranchQty } from '../modules/inventory/PencocokanData';
import {
  RM_WAREHOUSE_DEFINITIONS,
  getRmWarehouseById,
  type CapacityUnit,
  type RmWarehouseBranch,
  type RmWarehouseCode,
} from '../config/warehouseCapacity';

const MTS_FALLBACK_CSV_URL =
  'https://docs.google.com/spreadsheets/d/e/2PACX-1vSbvA_5FOxi2-nkfz8iJbptOhDfBCLM5LnTwrVLeJ4pf1hlGjSBywsTXQYYtEjuo0DY2M63wcJmc0tP/pub?gid=263347272&single=true&output=csv&hl=id';

const COLLECTION_NAME = 'rm_warehouse_capacities';
const LOCAL_STORAGE_KEY = 'dwh_rm_warehouse_capacities_v1';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId: string | undefined;
    email: string | null | undefined;
    emailVerified: boolean | undefined;
  };
}

function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): FirestoreErrorInfo {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
    },
  };
  console.warn('Firestore Operation Warning:', JSON.stringify(errInfo));
  return errInfo;
}

export interface RmWarehouseCapacityRecord {
  id: string;
  branch: RmWarehouseBranch;
  warehouseCode: RmWarehouseCode;
  warehouseName: string;
  capacity: number;
  unit: CapacityUnit;
  notes: string;
  updatedAt: number;
  updatedBy: string;
  updatedByRole: 'SUPER_ADMIN' | 'HQ';
}

export type RmWarehouseCapacityMap = Record<string, RmWarehouseCapacityRecord>;

export interface MtsLocatorItem {
  sku: string;
  name: string;
  uom: string;
  lastQty: number;
  startQty: number;
  whGroup: string;
  parentGroup: string;
  classification: string;
  area: string;
  locator: string;
}

export interface MtsLocatorAggregate {
  locator: string;
  area: string;
  kgQty: number;
  allUomQty: number;
  uomTotals: Record<string, number>;
  skuCount: number;
  nonZeroSkuCount: number;
  items: MtsLocatorItem[];
}

export interface RmWarehouseMtsSnapshot {
  pulledAt: string;
  periode: string;
  totalCsvRows: number;
  fetchedAt: number;
  byLocator: Record<string, MtsLocatorAggregate>;
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timeout (${ms}ms)`)), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export function getLocalWarehouseCapacities(): RmWarehouseCapacityMap {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveLocalWarehouseCapacities(map: RmWarehouseCapacityMap) {
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(map));
  } catch (e) {
    console.warn('Failed to persist warehouse capacities locally:', e);
  }
}

export async function testWarehouseCapacityConnection(): Promise<boolean> {
  try {
    await withTimeout(
      getDocFromServer(doc(db, COLLECTION_NAME, '_healthcheck')),
      3000,
      'Firestore healthcheck'
    );
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.warn('Firestore appears offline for rm_warehouse_capacities.');
    }
    return false;
  }
}

export async function loadWarehouseCapacities(): Promise<RmWarehouseCapacityMap> {
  const localMap = getLocalWarehouseCapacities();
  try {
    const colRef = collection(db, COLLECTION_NAME);
    const snap = await withTimeout(getDocs(colRef), 4500, 'Load rm_warehouse_capacities');
    const merged: RmWarehouseCapacityMap = { ...localMap };

    snap.forEach((docSnap) => {
      const data = docSnap.data() as Partial<RmWarehouseCapacityRecord>;
      const def = getRmWarehouseById(docSnap.id);
      if (!def) return;

      const capNum = typeof data.capacity === 'number' && Number.isFinite(data.capacity) ? data.capacity : 0;
      const unit: CapacityUnit =
        data.unit === 'Kg' || data.unit === 'Ton' || data.unit === 'Qty' ? data.unit : def.defaultUnit;
      const role: 'SUPER_ADMIN' | 'HQ' = data.updatedByRole === 'HQ' ? 'HQ' : 'SUPER_ADMIN';

      const remoteRecord: RmWarehouseCapacityRecord = {
        id: def.id,
        branch: def.branch,
        warehouseCode: def.warehouseCode,
        warehouseName: def.warehouseName,
        capacity: Math.max(0, capNum),
        unit,
        notes: typeof data.notes === 'string' ? data.notes : '',
        updatedAt: typeof data.updatedAt === 'number' ? data.updatedAt : 0,
        updatedBy: typeof data.updatedBy === 'string' ? data.updatedBy : '',
        updatedByRole: role,
      };

      const existingLocal = merged[def.id];
      if (!existingLocal || remoteRecord.updatedAt >= (existingLocal.updatedAt || 0)) {
        merged[def.id] = remoteRecord;
      }
    });

    saveLocalWarehouseCapacities(merged);
    return merged;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, COLLECTION_NAME);
    return localMap;
  }
}

export async function saveWarehouseCapacity(params: {
  warehouseId: string;
  capacity: number;
  unit: CapacityUnit;
  notes?: string;
  updatedBy: string;
  updatedByRole: 'SUPER_ADMIN' | 'HQ';
}): Promise<{ record: RmWarehouseCapacityRecord; syncedToCloud: boolean }> {
  if (params.updatedByRole !== 'SUPER_ADMIN' && params.updatedByRole !== 'HQ') {
    throw new Error('Akses ditolak: Hanya Super Admin dan HQ Admin yang dapat mengubah kapasitas gudang.');
  }

  const def = getRmWarehouseById(params.warehouseId);
  if (!def) {
    throw new Error(`Definisi gudang tidak ditemukan: ${params.warehouseId}`);
  }

  const numericCapacity = Number(params.capacity);
  if (!Number.isFinite(numericCapacity) || numericCapacity < 0) {
    throw new Error('Kapasitas gudang harus berupa angka 0 atau lebih besar.');
  }

  const safeUnit: CapacityUnit =
    params.unit === 'Kg' || params.unit === 'Ton' || params.unit === 'Qty' ? params.unit : def.defaultUnit;

  const record: RmWarehouseCapacityRecord = {
    id: def.id,
    branch: def.branch,
    warehouseCode: def.warehouseCode,
    warehouseName: def.warehouseName,
    capacity: Math.round(numericCapacity * 1000) / 1000,
    unit: safeUnit,
    notes: String(params.notes || '').trim().slice(0, 300),
    updatedAt: Date.now(),
    updatedBy: String(params.updatedBy || 'Admin').trim().slice(0, 100),
    updatedByRole: params.updatedByRole,
  };

  // Always update local cache optimistically so UI reflects immediately
  const currentLocal = getLocalWarehouseCapacities();
  const nextLocal: RmWarehouseCapacityMap = { ...currentLocal, [def.id]: record };
  saveLocalWarehouseCapacities(nextLocal);

  let syncedToCloud = false;
  try {
    const docRef = doc(db, COLLECTION_NAME, def.id);
    await withTimeout(setDoc(docRef, record, { merge: true }), 4500, `Save ${COLLECTION_NAME}/${def.id}`);
    syncedToCloud = true;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `${COLLECTION_NAME}/${def.id}`);
  }

  return { record, syncedToCloud };
}

export function isKgUom(uom: string): boolean {
  const norm = String(uom || '').trim().toLowerCase();
  return norm === 'kilo gram' || norm === 'kilogram' || norm === 'kg' || norm === 'kgs';
}

export async function fetchRmWarehouseMtsSnapshot(
  forceFresh = false
): Promise<RmWarehouseMtsSnapshot> {
  const rows = await fetchAndParseCSV<string[]>(
    '/api/stock-summary',
    forceFresh,
    MTS_FALLBACK_CSV_URL
  );

  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('Data MTS (ERP) kosong atau gagal dimuat.');
  }

  // Locate header row (contains 'Locator' and 'Search Key' or 'Last Qty')
  let headerIdx = -1;
  for (let i = 0; i < Math.min(12, rows.length); i++) {
    const joined = (rows[i] || []).map((c) => String(c || '').trim().toLowerCase());
    if (joined.includes('locator') && (joined.includes('search key') || joined.some((c) => c.includes('last qty')))) {
      headerIdx = i;
      break;
    }
  }
  if (headerIdx === -1) {
    for (let i = 0; i < Math.min(10, rows.length); i++) {
      if ((rows[i] || []).filter((v) => String(v || '').trim().length > 0).length > 4) {
        headerIdx = i;
        break;
      }
    }
  }
  if (headerIdx === -1) {
    throw new Error('Format header CSV Data MTS (ERP) tidak dikenali.');
  }

  // Extract metadata (`Periode` from top rows & `Terakhir Ditarik` from headers)
  let periode = '';
  let pulledAt = '';

  for (let i = 0; i < headerIdx; i++) {
    for (const cell of rows[i] || []) {
      const txt = String(cell || '').trim();
      if (!periode && /periode/i.test(txt)) {
        periode = txt.replace(/^periode\s*:?\s*/i, '').trim() || txt;
      }
      if (!pulledAt && /terakhir\s*ditarik/i.test(txt)) {
        pulledAt = txt.replace(/^terakhir\s*ditarik\s*:?\s*/i, '').trim();
      }
    }
  }

  const headers = (rows[headerIdx] || []).map((h) => String(h || '').trim());
  for (const h of headers) {
    if (!pulledAt && /terakhir\s*ditarik/i.test(h)) {
      pulledAt = h.replace(/^terakhir\s*ditarik\s*:?\s*/i, '').trim();
    }
  }

  const findCol = (exact: string, fallbackContains?: string) => {
    const ex = exact.toLowerCase();
    const idx = headers.findIndex((h) => h.toLowerCase() === ex);
    if (idx !== -1) return idx;
    if (fallbackContains) {
      const fb = fallbackContains.toLowerCase();
      return headers.findIndex((h) => h.toLowerCase().includes(fb));
    }
    return -1;
  };

  const colWhGroup = findCol('WH Group', 'wh group');
  const colArea = findCol('Area', 'area');
  const colLocator = findCol('Locator', 'locator');
  const colParentGroup = findCol('Parent Group', 'parent group');
  const colClass = findCol('Classification', 'classification');
  const colSku = findCol('Search Key', 'search key');
  const colName = findCol('Name', 'name');
  const colUom = findCol('UOM', 'uom');
  const colStartQty = findCol('StartQty', 'start');
  const colLastQty = findCol('Last Qty', 'last qty');

  if (colLocator === -1 || colLastQty === -1) {
    throw new Error('Kolom Locator atau Last Qty tidak ditemukan pada Data MTS (ERP).');
  }

  // Prepare target locator dictionary
  const targetLocators = new Set<string>();
  const byLocator: Record<string, MtsLocatorAggregate> = {};

  for (const def of RM_WAREHOUSE_DEFINITIONS) {
    for (const loc of def.locators) {
      const normLoc = loc.trim().toUpperCase();
      targetLocators.add(normLoc);
      if (!byLocator[normLoc]) {
        byLocator[normLoc] = {
          locator: loc,
          area: def.branch,
          kgQty: 0,
          allUomQty: 0,
          uomTotals: {},
          skuCount: 0,
          nonZeroSkuCount: 0,
          items: [],
        };
      }
    }
  }

  for (let i = headerIdx + 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r || r.length === 0) continue;

    const rawLoc = String(r[colLocator] || '').trim();
    if (!rawLoc) continue;
    const normLoc = rawLoc.toUpperCase();
    if (!targetLocators.has(normLoc)) continue;

    const uom = colUom !== -1 ? String(r[colUom] || '').trim() || '-' : '-';
    const lastQty = parseBranchQty(r[colLastQty]);
    const startQty = colStartQty !== -1 ? parseBranchQty(r[colStartQty]) : 0;
    const sku = colSku !== -1 ? String(r[colSku] || '').trim() : '-';
    const name = colName !== -1 ? String(r[colName] || '').trim() : '-';
    const whGroup = colWhGroup !== -1 ? String(r[colWhGroup] || '').trim() : '';
    const parentGroup = colParentGroup !== -1 ? String(r[colParentGroup] || '').trim() : '';
    const classification = colClass !== -1 ? String(r[colClass] || '').trim() : '';
    const rowArea = colArea !== -1 ? String(r[colArea] || '').trim() : '';

    const agg = byLocator[normLoc];
    if (rowArea) agg.area = rowArea;

    agg.skuCount += 1;
    if (Math.abs(lastQty) > 0.0001) {
      agg.nonZeroSkuCount += 1;
    }

    agg.allUomQty += lastQty;
    if (isKgUom(uom)) {
      agg.kgQty += lastQty;
    }

    const uomKey = uom || 'Lainnya';
    agg.uomTotals[uomKey] = (agg.uomTotals[uomKey] || 0) + lastQty;

    agg.items.push({
      sku,
      name,
      uom,
      lastQty,
      startQty,
      whGroup,
      parentGroup,
      classification,
      area: rowArea || agg.area,
      locator: rawLoc,
    });
  }

  // Sort items within each locator descending by lastQty
  for (const key of Object.keys(byLocator)) {
    byLocator[key].items.sort((a, b) => b.lastQty - a.lastQty);
  }

  return {
    pulledAt,
    periode,
    totalCsvRows: Math.max(0, rows.length - headerIdx - 1),
    fetchedAt: Date.now(),
    byLocator,
  };
}
