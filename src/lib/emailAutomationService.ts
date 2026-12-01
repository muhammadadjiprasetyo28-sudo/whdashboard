import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  setDoc,
} from 'firebase/firestore';
import { AREA_URLS } from '../config/areas';
import {
  DEFAULT_EMAIL_AUTOMATION_SETTINGS,
  DEFAULT_EMAIL_RULES,
  type EmailAutomationSettings,
  type EmailDeliveryLog,
  type EmailRecipientRule,
} from '../config/emailRecipients';
import {
  getSmartMtsQty,
  parseBranchQty,
  parseMtsEntry,
  type MtsEntry,
} from '../modules/inventory/PencocokanData';
import { fetchAndParseCSV } from './csvCache';
import { formatToDDMMYYYY, parseToIsoDate } from './dateUtils';
import { auth, db, logAudit } from './firebase';
import { sendGmailMessage } from './gmail';
import { fetchCombinedProducts, fetchSheetData } from './sheets';

export const CATEGORY_LABELS: Record<string, string> = {
  INPUT: 'Accessories',
  'INPUT RM': 'Raw Material',
  'INPUT MFG': 'Manufacturing',
  'INPUT SUPPLIES': 'Supplies & GA',
};

export interface DiscrepancyStockItem {
  area: string;
  locator: string;
  kodeProduk: string;
  namaProduk: string;
  uom: string;
  source: string;
  categoryLabel: string;
  stokRill: number;
  stockSistem: number;
  selisih: number;
  status: 'SESUAI' | 'SELISIH';
}

export interface CompiledDiscrepancyDataset {
  reportDateIso: string;
  generatedAt: number;
  allItems: DiscrepancyStockItem[];
  discrepantItems: DiscrepancyStockItem[];
  failedAreas: string[];
}

const SETTINGS_STORAGE_KEY = 'dwh_email_automation_settings_v1';
const LOGS_STORAGE_KEY = 'dwh_email_delivery_logs_v1';
const FIRESTORE_SETTINGS_DOC_ID = 'default_10am_schedule';
const FIRESTORE_TIMEOUT_MS = 3500;
const DATASET_CACHE_TTL_MS = 3 * 60 * 1000;

let compiledDatasetCache: CompiledDiscrepancyDataset | null = null;

function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  fallback: T
): Promise<T> {
  return new Promise<T>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(fallback);
      }
    }, ms);

    promise
      .then((res) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(res);
        }
      })
      .catch(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(fallback);
        }
      });
  });
}

const MTS_CSV_FALLBACK_URL =
  'https://docs.google.com/spreadsheets/d/e/2PACX-1vSbvA_5FOxi2-nkfz8iJbptOhDfBCLM5LnTwrVLeJ4pf1hlGjSBywsTXQYYtEjuo0DY2M63wcJmc0tP/pub?gid=263347272&single=true&output=csv';

// ============================================================================
// JAKARTA (WIB / UTC+7) TIMEZONE UTILITIES
// ============================================================================
export function getJakartaNow(): {
  dateIso: string;
  hhmm: string;
  hours: number;
  minutes: number;
  seconds: number;
  minutesSinceMidnight: number;
  displayDateTime: string;
} {
  const now = new Date();
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const parts = fmt.formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value || '00';
  const year = get('year');
  const month = get('month');
  const day = get('day');
  let hour = parseInt(get('hour'), 10);
  if (hour === 24) hour = 0;
  const minute = parseInt(get('minute'), 10);
  const second = parseInt(get('second'), 10);

  const hhStr = String(hour).padStart(2, '0');
  const mmStr = String(minute).padStart(2, '0');
  const ssStr = String(second).padStart(2, '0');

  return {
    dateIso: `${year}-${month}-${day}`,
    hhmm: `${hhStr}:${mmStr}`,
    hours: hour,
    minutes: minute,
    seconds: second,
    minutesSinceMidnight: hour * 60 + minute,
    displayDateTime: `${day}/${month}/${year} ${hhStr}:${mmStr}:${ssStr} WIB`,
  };
}

export function parseTimeToMinutes(hhmm: string): number {
  const [hStr, mStr] = (hhmm || '10:00').split(':');
  const h = Math.min(23, Math.max(0, parseInt(hStr || '10', 10) || 0));
  const m = Math.min(59, Math.max(0, parseInt(mStr || '0', 10) || 0));
  return h * 60 + m;
}

export function getCountdownToSchedule(
  sendTime: string,
  alreadySentToday: boolean
): string {
  const now = getJakartaNow();
  const targetMins = parseTimeToMinutes(sendTime);
  const currentTotalSeconds =
    now.hours * 3600 + now.minutes * 60 + now.seconds;
  let targetTotalSeconds = targetMins * 60;

  if (alreadySentToday || currentTotalSeconds >= targetTotalSeconds) {
    targetTotalSeconds += 24 * 3600;
  }

  const diff = Math.max(0, targetTotalSeconds - currentTotalSeconds);
  const hrs = Math.floor(diff / 3600);
  const mins = Math.floor((diff % 3600) / 60);
  const secs = diff % 60;

  return `${String(hrs).padStart(2, '0')}j ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}d`;
}

export function formatIdNumber(num: number): string {
  if (num === null || num === undefined || isNaN(num)) return '0,00';
  return num.toLocaleString('id-ID', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 3,
  });
}

function escapeHtml(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ============================================================================
// PERSISTENCE (FIRESTORE + LOCAL STORAGE CACHE)
// ============================================================================
function handleFirestoreServiceError(
  error: unknown,
  operationType: 'create' | 'update' | 'get' | 'list',
  path: string
) {
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: auth.currentUser?.uid || null,
      email: auth.currentUser?.email || null,
      emailVerified: auth.currentUser?.emailVerified ?? null,
    },
  };
  console.warn('Firestore Email Automation Notice:', JSON.stringify(errInfo));
}

function mergeRulesWithDefaults(savedRules?: EmailRecipientRule[]): EmailRecipientRule[] {
  if (!Array.isArray(savedRules) || savedRules.length === 0) {
    return DEFAULT_EMAIL_RULES.map((r) => ({ ...r, recipients: [...r.recipients] }));
  }
  const byId = new Map(savedRules.map((r) => [r.id, r]));
  const merged: EmailRecipientRule[] = DEFAULT_EMAIL_RULES.map((def) => {
    const existing = byId.get(def.id);
    if (!existing) return { ...def, recipients: [...def.recipients] };
    return {
      ...def,
      ...existing,
      recipients: Array.isArray(existing.recipients) && existing.recipients.length > 0
        ? existing.recipients
        : [...def.recipients],
    };
  });
  // Preserve any custom rules added by user
  savedRules.forEach((r) => {
    if (!DEFAULT_EMAIL_RULES.some((d) => d.id === r.id)) {
      merged.push(r);
    }
  });
  return merged;
}

export function getLocalEmailAutomationSettings(): EmailAutomationSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<EmailAutomationSettings>;
      return {
        ...DEFAULT_EMAIL_AUTOMATION_SETTINGS,
        ...parsed,
        rules: mergeRulesWithDefaults(parsed.rules),
      };
    }
  } catch {
    // ignore
  }
  return {
    ...DEFAULT_EMAIL_AUTOMATION_SETTINGS,
    rules: mergeRulesWithDefaults(),
  };
}

export function getLocalEmailDeliveryLogs(maxCount = 100): EmailDeliveryLog[] {
  try {
    const raw = localStorage.getItem(LOGS_STORAGE_KEY);
    if (raw) {
      const localList: EmailDeliveryLog[] = JSON.parse(raw);
      return localList
        .filter((l) => Boolean(l && l.id))
        .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))
        .slice(0, maxCount);
    }
  } catch {
    // ignore
  }
  return [];
}

export async function loadEmailAutomationSettings(): Promise<EmailAutomationSettings> {
  const localResolved = getLocalEmailAutomationSettings();

  try {
    const docRef = doc(db, 'email_automation_settings', FIRESTORE_SETTINGS_DOC_ID);
    const snap = await withTimeout(getDoc(docRef), FIRESTORE_TIMEOUT_MS, null);
    if (snap && snap.exists()) {
      const remote = snap.data() as Partial<EmailAutomationSettings>;
      const resolved: EmailAutomationSettings = {
        ...DEFAULT_EMAIL_AUTOMATION_SETTINGS,
        ...remote,
        rules: mergeRulesWithDefaults(remote.rules),
      };
      // Keep newer local timestamp if user just toggled offline/quickly
      if ((localResolved.updatedAt || 0) > (resolved.updatedAt || 0)) {
        return localResolved;
      }
      try {
        localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(resolved));
      } catch {
        // ignore quota errors
      }
      return resolved;
    }
  } catch (err) {
    handleFirestoreServiceError(
      err,
      'get',
      `email_automation_settings/${FIRESTORE_SETTINGS_DOC_ID}`
    );
  }

  return localResolved;
}

export function saveLocalEmailAutomationSettings(
  settings: EmailAutomationSettings
): EmailAutomationSettings {
  const payload: EmailAutomationSettings = {
    enabled: Boolean(settings.enabled),
    sendTime: String(settings.sendTime || '10:00').slice(0, 10),
    timezone: String(settings.timezone || 'Asia/Jakarta').slice(0, 50),
    skipIfZeroVariance: Boolean(settings.skipIfZeroVariance),
    lastAutoSentDate: String(settings.lastAutoSentDate || '').slice(0, 20),
    ...(settings.lastSentTimestamp ? { lastSentTimestamp: settings.lastSentTimestamp } : {}),
    rules: settings.rules.slice(0, 50),
    updatedAt: Date.now(),
    updatedBy: String(settings.updatedBy || 'Admin').slice(0, 100),
  };

  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(payload));
  } catch (e) {
    console.warn('Gagal menyimpan settings email ke localStorage:', e);
  }
  return payload;
}

export async function saveEmailAutomationSettings(
  settings: EmailAutomationSettings
): Promise<EmailAutomationSettings> {
  const payload = saveLocalEmailAutomationSettings(settings);

  try {
    const docRef = doc(db, 'email_automation_settings', FIRESTORE_SETTINGS_DOC_ID);
    await withTimeout(setDoc(docRef, payload, { merge: true }), FIRESTORE_TIMEOUT_MS, undefined);
  } catch (err) {
    handleFirestoreServiceError(
      err,
      'update',
      `email_automation_settings/${FIRESTORE_SETTINGS_DOC_ID}`
    );
  }

  return payload;
}

export async function logEmailDelivery(
  entry: Omit<EmailDeliveryLog, 'id' | 'timestamp'> & {
    id?: string;
    timestamp?: number;
  }
): Promise<EmailDeliveryLog> {
  const timestamp = entry.timestamp || Date.now();
  const id =
    entry.id ||
    `eml_${timestamp}_${Math.random().toString(36).substring(2, 8)}`;

  const logEntry: EmailDeliveryLog = {
    id,
    timestamp,
    dateStr: String(entry.dateStr || getJakartaNow().dateIso).slice(0, 20),
    ruleId: String(entry.ruleId).slice(0, 100),
    ruleLabel: String(entry.ruleLabel).slice(0, 150),
    scopeType: entry.scopeType,
    targetScope: String(entry.targetScope).slice(0, 100),
    recipients: (entry.recipients || []).slice(0, 20),
    discrepancyCount: Number(entry.discrepancyCount || 0),
    status: entry.status,
    ...(entry.messageId ? { messageId: String(entry.messageId).slice(0, 200) } : {}),
    ...(entry.errorMessage
      ? { errorMessage: String(entry.errorMessage).slice(0, 500) }
      : {}),
    ...(entry.sentBy ? { sentBy: String(entry.sentBy).slice(0, 120) } : {}),
    triggerType: entry.triggerType,
  };

  try {
    const raw = localStorage.getItem(LOGS_STORAGE_KEY);
    const list: EmailDeliveryLog[] = raw ? JSON.parse(raw) : [];
    list.unshift(logEntry);
    if (list.length > 300) list.length = 300;
    localStorage.setItem(LOGS_STORAGE_KEY, JSON.stringify(list));
  } catch {
    // ignore
  }

  try {
    const docRef = doc(db, 'email_delivery_logs', id);
    await withTimeout(setDoc(docRef, logEntry), FIRESTORE_TIMEOUT_MS, undefined);
  } catch (err) {
    handleFirestoreServiceError(err, 'create', `email_delivery_logs/${id}`);
  }

  return logEntry;
}

export async function getEmailDeliveryLogs(maxCount = 100): Promise<EmailDeliveryLog[]> {
  const merged = new Map<string, EmailDeliveryLog>();

  getLocalEmailDeliveryLogs(maxCount * 2).forEach((l) => {
    merged.set(l.id, l);
  });

  try {
    const colRef = collection(db, 'email_delivery_logs');
    const q = query(colRef, orderBy('timestamp', 'desc'), limit(maxCount));
    const snap = await withTimeout(getDocs(q), FIRESTORE_TIMEOUT_MS, null);
    if (snap) {
      snap.forEach((docSnap) => {
        const data = docSnap.data() as EmailDeliveryLog;
        merged.set(docSnap.id, { ...data, id: data.id || docSnap.id });
      });
    }
  } catch (err) {
    handleFirestoreServiceError(err, 'list', 'email_delivery_logs');
  }

  return Array.from(merged.values())
    .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))
    .slice(0, maxCount);
}

// ============================================================================
// RECONCILIATION DISCREPANCY ENGINE (ALL 11 BRANCHES & ALL CATEGORIES)
// ============================================================================
export async function computeAllBranchDiscrepancies(
  targetDateIso?: string,
  forceFresh = false
): Promise<CompiledDiscrepancyDataset> {
  const reportDateIso = targetDateIso || getJakartaNow().dateIso;

  if (
    !forceFresh &&
    compiledDatasetCache &&
    compiledDatasetCache.reportDateIso === reportDateIso &&
    Date.now() - compiledDatasetCache.generatedAt < DATASET_CACHE_TTL_MS
  ) {
    return compiledDatasetCache;
  }

  const mtsMap = new Map<string, MtsEntry>();
  const globalPMap = new Map<string, { nama: string; satuan: string }>();
  const reversePMap = new Map<string, string>();

  // 1 & 2. Pre-fetch combined master product dictionary & MTS summary CSV in parallel
  const [combinedProds, dataMts] = await Promise.all([
    withTimeout(
      fetchCombinedProducts(forceFresh).catch(() => []),
      15000,
      []
    ),
    withTimeout(
      fetchAndParseCSV<string[]>(
        '/api/stock-summary',
        forceFresh,
        MTS_CSV_FALLBACK_URL
      ).catch(() => []),
      15000,
      []
    ),
  ]);

  combinedProds.forEach((p) => {
    const code = (p.kode || '').trim();
    const name = (p.nama || '').trim();
    if (code) {
      globalPMap.set(code, { nama: name, satuan: p.satuan });
      globalPMap.set(code.toUpperCase(), { nama: name, satuan: p.satuan });
      if (name) reversePMap.set(name.toUpperCase(), code);
    }
  });

  try {

    if (dataMts.length > 0) {
      let headerIndex = 0;
      for (let i = 0; i < Math.min(10, dataMts.length); i++) {
        const nonEmpty = dataMts[i].filter(
          (val) => String(val).trim().length > 0
        ).length;
        if (nonEmpty > 5) {
          headerIndex = i;
          break;
        }
      }
      const rawHeaders = dataMts[headerIndex] || [];
      const cleanedHeaders = rawHeaders.map((h) => String(h).trim());

      const colLoc = cleanedHeaders.findIndex((h) =>
        h.toLowerCase().includes('locator')
      );
      const colWhGroup = cleanedHeaders.findIndex(
        (h) =>
          h.toLowerCase() === 'wh group' || h.toLowerCase().includes('group')
      );
      const colArea = cleanedHeaders.findIndex(
        (h) => h.toLowerCase() === 'area'
      );
      const colSku = cleanedHeaders.findIndex(
        (h) =>
          h.toLowerCase().includes('search key') ||
          h.toLowerCase() === 'sku' ||
          h.toLowerCase().includes('produk')
      );
      const colName = cleanedHeaders.findIndex(
        (h) => h.toLowerCase() === 'name' || h.toLowerCase().includes('nama')
      );
      const colLastQty = cleanedHeaders.findIndex(
        (h) =>
          h.toLowerCase().includes('last qty') ||
          h.toLowerCase().includes('sistem')
      );

      dataMts.slice(headerIndex + 1).forEach((row) => {
        const loc =
          colLoc !== -1 ? String(row[colLoc] || '').trim().toUpperCase() : '';
        const whGroup =
          colWhGroup !== -1
            ? String(row[colWhGroup] || '').trim().toUpperCase()
            : '';
        const rowArea =
          colArea !== -1
            ? String(row[colArea] || '').trim().toUpperCase()
            : '';
        const sku =
          colSku !== -1 ? String(row[colSku] || '').trim().toUpperCase() : '';
        const name =
          colName !== -1
            ? String(row[colName] || '').trim().toUpperCase()
            : '';

        let entry: MtsEntry = {
          raw: '',
          isEndWith000: false,
          baseVal: 0,
          thousandVal: 0,
          parsedVal: 0,
        };
        if (colLastQty !== -1 && row[colLastQty] !== undefined) {
          entry = parseMtsEntry(row[colLastQty]);
        }

        const locCandidates = [loc, whGroup].filter(Boolean);
        locCandidates.forEach((l) => {
          if (sku) {
            mtsMap.set(`${l}_${sku}`, entry);
            mtsMap.set(`${sku}_${l}`, entry);
            if (rowArea) {
              mtsMap.set(`${rowArea}_${l}_${sku}`, entry);
            }
          }
          if (name) {
            mtsMap.set(`${l}_${name}`, entry);
            mtsMap.set(`${name}_${l}`, entry);
            if (rowArea) {
              mtsMap.set(`${rowArea}_${l}_${name}`, entry);
            }
          }
        });
      });
    }
  } catch (err) {
    console.error('Gagal mengambil data MTS untuk email:', err);
  }

  // 3. Aggregate across all 11 branches in controlled batches with per-branch timeout
  const allItems: DiscrepancyStockItem[] = [];
  const failedAreas: string[] = [];
  const urlEntries = Object.entries(AREA_URLS);

  for (let i = 0; i < urlEntries.length; i += 4) {
    const batch = urlEntries.slice(i, i + 4);
    await Promise.all(
      batch.map(async ([aName, aUrl]) => {
        try {
          const sheetsResult = await withTimeout(
            Promise.all([
              fetchSheetData(aUrl, "'INPUT'!A2:J", forceFresh, aName).catch(() => []),
              fetchSheetData(aUrl, "'INPUT RM'!A2:J", forceFresh, aName).catch(() => []),
              fetchSheetData(aUrl, "'INPUT MFG'!A2:J", forceFresh, aName).catch(() => []),
              fetchSheetData(aUrl, "'INPUT SUPPLIES'!A2:J", forceFresh, aName).catch(() => []),
              fetchSheetData(aUrl, "'MASTER_PRODUK'!A2:D", forceFresh, aName).catch(() => []),
              fetchSheetData(aUrl, "'MASTER_LOCATOR'!A2:E", forceFresh, aName).catch(() => []),
            ]),
            18000,
            null
          );

          if (!sheetsResult) {
            failedAreas.push(aName);
            return;
          }

          const [tn, tr, tm, ts, pr, lr] = sheetsResult;

          const pMap = new Map(globalPMap);
          const localReversePMap = new Map(reversePMap);

          (pr || [])
            .filter(
              (r: any[]) =>
                r.length > 0 && r[0] && r[0] !== '#N/A' && r[1] !== '#N/A'
            )
            .forEach((r: any[]) => {
              const kode = String(r[0]).trim();
              const nama = String(r[1] || '').trim();
              const satuan = String(r[2] || '').trim();
              pMap.set(kode, { nama, satuan });
              pMap.set(kode.toUpperCase(), { nama, satuan });
              if (nama) localReversePMap.set(nama.toUpperCase(), kode);
            });

          const lMap = new Map<
            string,
            { nama: string; whType: string; area: string }
          >();
          (lr || [])
            .filter(
              (r: any[]) =>
                r.length > 0 &&
                (r[0] || r[1]) &&
                r[0] !== '#N/A' &&
                r[1] !== '#N/A'
            )
            .forEach((r: any[]) => {
              const val = {
                nama: String(r[1] || r[0]).trim(),
                whType: String(r[3] || '').trim(),
                area: String(r[4] || aName).trim(),
              };
              if (r[0]) {
                const k = String(r[0]).trim();
                lMap.set(k, val);
                lMap.set(k.toUpperCase(), val);
              }
              if (r[1]) {
                const k = String(r[1]).trim();
                lMap.set(k, val);
                lMap.set(k.toUpperCase(), val);
              }
            });

          const branchStocksMap = new Map<
            string,
            {
              lCode: string;
              namaLocator: string;
              pCode: string;
              pName: string;
              uom: string;
              source: string;
              stokRill: number;
            }
          >();

          const applyTx = (
            tipe: string,
            pCode: string,
            pName: string,
            lCode: string,
            qty: number,
            uom: string,
            sourceSheet: string,
            tanggal: string
          ) => {
            if (tanggal && tanggal > reportDateIso) return;

            const itemKey = `${sourceSheet}_${lCode.toUpperCase().trim()}_${pCode.toUpperCase().trim()}`;
            if (!branchStocksMap.has(itemKey)) {
              const lData = lMap.get(lCode) ||
                lMap.get(lCode.toUpperCase()) || {
                  nama: lCode,
                  whType: '',
                  area: aName,
                };
              const pData = pMap.get(pCode) ||
                pMap.get(pCode.toUpperCase()) || {
                  nama: pName || pCode,
                  satuan: uom || 'Pcs',
                };

              branchStocksMap.set(itemKey, {
                lCode,
                namaLocator: lData.nama || lCode,
                pCode,
                pName: pData.nama || pName || pCode,
                uom: pData.satuan || uom || 'Pcs',
                source: sourceSheet,
                stokRill: 0,
              });
            }

            const entry = branchStocksMap.get(itemKey)!;
            const normType = tipe.replace(/\s+/g, '').toUpperCase();
            const isIN =
              normType === 'IN' ||
              normType.includes('AWAL') ||
              normType === 'MASUK' ||
              normType === 'RECEIPT';
            const isOUT =
              normType === 'OUT' ||
              normType === 'KELUAR' ||
              normType === 'ISSUE' ||
              normType === 'PEMAKAIAN' ||
              normType === 'TRANSFER' ||
              normType === 'TF';

            if (isIN) {
              entry.stokRill += qty;
            } else if (isOUT) {
              entry.stokRill -= qty;
            } else if (qty > 0 && !['TRANSFER', 'TF'].includes(normType)) {
              entry.stokRill += qty;
            }
          };

          const processBranchRows = (rows: any[], sourceSheet: string) => {
            const valid = (rows || []).filter((r: any[]) => {
              if (r.length === 0) return false;
              const tanggal = String(r[0] || '').trim();
              const nama = String(r[1] || '').trim();
              const kode = String(r[9] || '').trim();
              return (
                tanggal !== '' &&
                nama !== '' &&
                kode !== '#N/A' &&
                nama !== '#N/A' &&
                tanggal !== '#N/A'
              );
            });

            valid.forEach((r: any[]) => {
              const tanggal = parseToIsoDate(String(r[0] || '').trim());
              const pName = String(r[1] || '').trim();
              let pCode = String(r[9] || '').trim();
              const tipe = String(r[4] || '').replace(/\s+/g, '').toUpperCase();
              const uom = String(r[3] || '').trim();

              if (!pName && !pCode) return;
              if (!pCode || pCode === '#N/A') {
                pCode = localReversePMap.get(pName.toUpperCase()) || pName;
              }

              const qty = parseBranchQty(r[2]);
              let fromLocator = String(r[5] || '').trim();
              let toLocator = String(r[6] || '').trim();
              if (!fromLocator && !toLocator) fromLocator = 'UNKNOWN_L';

              if (['TRANSFER', 'TF', 'TRF'].includes(tipe)) {
                applyTx(
                  'OUT',
                  pCode,
                  pName,
                  fromLocator || 'UNKNOWN_L',
                  qty,
                  uom,
                  sourceSheet,
                  tanggal
                );
                if (toLocator) {
                  applyTx(
                    'IN',
                    pCode,
                    pName,
                    toLocator,
                    qty,
                    uom,
                    sourceSheet,
                    tanggal
                  );
                }
              } else {
                applyTx(
                  tipe || 'IN',
                  pCode,
                  pName,
                  fromLocator || toLocator || 'UNKNOWN_L',
                  qty,
                  uom,
                  sourceSheet,
                  tanggal
                );
              }
            });
          };

          processBranchRows(tn, 'INPUT');
          processBranchRows(tr, 'INPUT RM');
          processBranchRows(tm, 'INPUT MFG');
          processBranchRows(ts, 'INPUT SUPPLIES');

          branchStocksMap.forEach((item) => {
            const locKey = item.lCode.toUpperCase().trim();
            const namaLocKey = (item.namaLocator || '').toUpperCase().trim();
            const productCodeUpper = item.pCode.toUpperCase().trim();
            const productNameUpper = item.pName.toUpperCase().trim();
            const areaUpper = aName.toUpperCase().trim();

            const lookupKeys = [
              `${areaUpper}_${locKey}_${productCodeUpper}`,
              `${areaUpper}_${locKey}_${productNameUpper}`,
              `${areaUpper}_${namaLocKey}_${productCodeUpper}`,
              `${areaUpper}_${namaLocKey}_${productNameUpper}`,
              `${locKey}_${productCodeUpper}`,
              `${locKey}_${productNameUpper}`,
              `${namaLocKey}_${productCodeUpper}`,
              `${namaLocKey}_${productNameUpper}`,
              `${productCodeUpper}_${locKey}`,
              `${productNameUpper}_${locKey}`,
              `${productCodeUpper}_${namaLocKey}`,
              `${productNameUpper}_${namaLocKey}`,
              `${locKey}_${productCodeUpper.replace(/\s+/g, '')}`,
              `${productCodeUpper.replace(/\s+/g, '')}_${locKey}`,
              `${namaLocKey}_${productCodeUpper.replace(/\s+/g, '')}`,
              `${productCodeUpper.replace(/\s+/g, '')}_${namaLocKey}`,
            ];

            let matchedEntry: MtsEntry | undefined;
            for (const k of lookupKeys) {
              if (mtsMap.has(k)) {
                matchedEntry = mtsMap.get(k);
                break;
              }
            }

            let matchedLastQty = matchedEntry
              ? getSmartMtsQty(
                  matchedEntry,
                  item.stokRill,
                  0,
                  item.uom,
                  item.pCode
                )
              : 0;

            if (
              areaUpper === 'SEMARANG' &&
              item.source === 'INPUT' &&
              matchedLastQty === 0
            ) {
              matchedLastQty = item.stokRill;
            }

            const stokRill = Math.round(item.stokRill * 1000) / 1000;
            const stockSistem = Math.round(matchedLastQty * 1000) / 1000;
            const selisih = Math.round((stokRill - stockSistem) * 1000) / 1000;
            const status = Math.abs(selisih) < 0.001 ? 'SESUAI' : 'SELISIH';

            allItems.push({
              area: aName,
              locator: item.namaLocator || item.lCode,
              kodeProduk: item.pCode,
              namaProduk: item.pName,
              uom: item.uom,
              source: item.source,
              categoryLabel: CATEGORY_LABELS[item.source] || item.source,
              stokRill,
              stockSistem,
              selisih,
              status,
            });
          });
        } catch (err) {
          console.error(`Gagal menarik data selisih cabang ${aName}:`, err);
          failedAreas.push(aName);
        }
      })
    );
  }

  const discrepantItems = allItems
    .filter((item) => item.status === 'SELISIH')
    .sort((a, b) => Math.abs(b.selisih) - Math.abs(a.selisih));

  const compiled: CompiledDiscrepancyDataset = {
    reportDateIso,
    generatedAt: Date.now(),
    allItems,
    discrepantItems,
    failedAreas,
  };
  compiledDatasetCache = compiled;
  return compiled;
}

export function getItemsForRule(
  allItems: DiscrepancyStockItem[],
  rule: EmailRecipientRule
): {
  scopedAll: DiscrepancyStockItem[];
  discrepancies: DiscrepancyStockItem[];
} {
  const scopedAll = allItems.filter((item) => {
    if (rule.scopeType === 'branch') {
      return item.area.toLowerCase() === rule.targetScope.toLowerCase();
    }
    return item.source.toUpperCase() === rule.targetScope.toUpperCase();
  });

  const discrepancies = scopedAll
    .filter((i) => i.status === 'SELISIH')
    .sort((a, b) => Math.abs(b.selisih) - Math.abs(a.selisih));

  return { scopedAll, discrepancies };
}

// ============================================================================
// HTML EMAIL TEMPLATE BUILDER
// ============================================================================
export function buildDiscrepancyEmailSubject(
  rule: EmailRecipientRule,
  discrepancyCount: number,
  reportDateIso: string
): string {
  const formattedDate = formatToDDMMYYYY(reportDateIso);
  if (discrepancyCount === 0) {
    return `[Dashboard WH] Laporan Stok ${rule.scopeDisplayName} - ${formattedDate} (Match 100%)`;
  }
  return `[Dashboard WH] Peringatan Selisih Stok ${rule.scopeDisplayName} (${discrepancyCount} SKU) - ${formattedDate}`;
}

export function buildDiscrepancyEmailHtml(
  rule: EmailRecipientRule,
  scopedAll: DiscrepancyStockItem[],
  discrepancies: DiscrepancyStockItem[],
  reportDateIso: string
): string {
  const formattedDate = formatToDDMMYYYY(reportDateIso);
  const jakartaTime = getJakartaNow().displayDateTime;
  const totalSku = scopedAll.length;
  const matchCount = totalSku - discrepancies.length;
  const accuracy =
    totalSku > 0 ? Math.round((matchCount / totalSku) * 100) : 100;

  const totalPlus = discrepancies
    .filter((d) => d.selisih > 0)
    .reduce((acc, d) => acc + d.selisih, 0);
  const totalMinus = discrepancies
    .filter((d) => d.selisih < 0)
    .reduce((acc, d) => acc + d.selisih, 0);

  const MAX_ROWS = 150;
  const rowsToRender = discrepancies.slice(0, MAX_ROWS);
  const hasMoreRows = discrepancies.length > MAX_ROWS;

  // Group count summary per branch if category report, or per category if branch report
  const groupSummaryMap = new Map<string, number>();
  discrepancies.forEach((d) => {
    const key = rule.scopeType === 'category' ? d.area : d.categoryLabel;
    groupSummaryMap.set(key, (groupSummaryMap.get(key) || 0) + 1);
  });
  const groupSummaryHtml = Array.from(groupSummaryMap.entries())
    .sort((a, b) => b[1] - a[1])
    .map(
      ([k, cnt]) =>
        `<span style="display:inline-block;margin:3px 6px 3px 0;padding:4px 10px;background:#f1f5f9;border:1px solid #cbd5e1;border-radius:999px;font-size:12px;color:#334155;"><strong>${escapeHtml(k)}</strong>: ${cnt} SKU</span>`
    )
    .join('');

  const tableRowsHtml = rowsToRender
    .map((item, idx) => {
      const isPositive = item.selisih > 0;
      const selisihFormatted = isPositive
        ? `+${formatIdNumber(item.selisih)}`
        : formatIdNumber(item.selisih);
      const selisihColor = isPositive ? '#1d4ed8' : '#dc2626';
      const rowBg = idx % 2 === 0 ? '#ffffff' : '#f8fafc';

      return `
        <tr style="background:${rowBg};border-bottom:1px solid #e2e8f0;">
          <td style="padding:8px 10px;font-size:12px;color:#64748b;text-align:center;">${idx + 1}</td>
          ${
            rule.scopeType === 'category'
              ? `<td style="padding:8px 10px;font-size:12px;font-weight:700;color:#0f172a;">${escapeHtml(item.area)}</td>`
              : `<td style="padding:8px 10px;font-size:12px;font-weight:600;color:#334155;">${escapeHtml(item.categoryLabel)}</td>`
          }
          <td style="padding:8px 10px;font-size:12px;color:#334155;">${escapeHtml(item.locator)}</td>
          <td style="padding:8px 10px;font-size:12px;font-family:monospace;color:#0f172a;font-weight:600;">${escapeHtml(item.kodeProduk)}</td>
          <td style="padding:8px 10px;font-size:12px;color:#1e293b;">${escapeHtml(item.namaProduk)}</td>
          <td style="padding:8px 10px;font-size:11px;color:#475569;text-align:center;">${escapeHtml(item.uom)}</td>
          <td style="padding:8px 10px;font-size:12px;font-family:monospace;text-align:right;color:#0f172a;">${formatIdNumber(item.stokRill)}</td>
          <td style="padding:8px 10px;font-size:12px;font-family:monospace;text-align:right;color:#0f172a;">${formatIdNumber(item.stockSistem)}</td>
          <td style="padding:8px 10px;font-size:12px;font-family:monospace;text-align:right;font-weight:700;color:${selisihColor};">${selisihFormatted}</td>
        </tr>
      `;
    })
    .join('');

  return `
<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <title>Laporan Selisih Stok Dashboard WH</title>
</head>
<body style="margin:0;padding:0;background-color:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f1f5f9;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:920px;background-color:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #cbd5e1;">
          <!-- Header -->
          <tr>
            <td style="background:linear-gradient(135deg,#1e1b4b 0%,#312e81 55%,#0f172a 100%);padding:24px 28px;color:#ffffff;">
              <div style="font-size:11px;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;color:#a5b4fc;margin-bottom:6px;">
                DASHBOARD WH • OTOMATISASI REKONSILIASI HARIAN
              </div>
              <h1 style="margin:0;font-size:20px;font-weight:800;line-height:1.3;color:#ffffff;">
                Laporan Selisih Stok — ${escapeHtml(rule.scopeDisplayName)}
              </h1>
              <p style="margin:6px 0 0 0;font-size:13px;color:#cbd5e1;">
                Periode Cut-off Data: <strong style="color:#ffffff;">${escapeHtml(formattedDate)}</strong> &nbsp;|&nbsp; Waktu Generate: ${escapeHtml(jakartaTime)}
              </p>
            </td>
          </tr>

          <!-- Summary KPI Cards -->
          <tr>
            <td style="padding:20px 28px 10px 28px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                <tr>
                  <td width="25%" style="padding:6px;">
                    <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:12px;">
                      <div style="font-size:11px;font-weight:700;color:#64748b;text-transform:uppercase;">Total SKU Dicek</div>
                      <div style="font-size:20px;font-weight:800;color:#0f172a;margin-top:4px;">${totalSku}</div>
                    </div>
                  </td>
                  <td width="25%" style="padding:6px;">
                    <div style="background:${discrepancies.length > 0 ? '#fef2f2' : '#ecfdf5'};border:1px solid ${discrepancies.length > 0 ? '#fecaca' : '#a7f3d0'};border-radius:10px;padding:12px;">
                      <div style="font-size:11px;font-weight:700;color:${discrepancies.length > 0 ? '#b91c1c' : '#047857'};text-transform:uppercase;">SKU Selisih</div>
                      <div style="font-size:20px;font-weight:800;color:${discrepancies.length > 0 ? '#dc2626' : '#059669'};margin-top:4px;">${discrepancies.length}</div>
                    </div>
                  </td>
                  <td width="25%" style="padding:6px;">
                    <div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:10px;padding:12px;">
                      <div style="font-size:11px;font-weight:700;color:#1d4ed8;text-transform:uppercase;">Akurasi Data</div>
                      <div style="font-size:20px;font-weight:800;color:#1e40af;margin-top:4px;">${accuracy}%</div>
                    </div>
                  </td>
                  <td width="25%" style="padding:6px;">
                    <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:12px;">
                      <div style="font-size:11px;font-weight:700;color:#64748b;text-transform:uppercase;">Total Selisih (+/-)</div>
                      <div style="font-size:13px;font-weight:700;color:#0f172a;margin-top:6px;font-family:monospace;">
                        <span style="color:#1d4ed8;">+${formatIdNumber(totalPlus)}</span> / <span style="color:#dc2626;">${formatIdNumber(totalMinus)}</span>
                      </div>
                    </div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          ${
            groupSummaryHtml
              ? `
          <tr>
            <td style="padding:4px 34px 14px 34px;">
              <div style="font-size:12px;font-weight:700;color:#475569;margin-bottom:6px;">
                Sebaran SKU Selisih per ${rule.scopeType === 'category' ? 'Cabang' : 'Kategori'}:
              </div>
              <div>${groupSummaryHtml}</div>
            </td>
          </tr>`
              : ''
          }

          <!-- Discrepancy Table -->
          <tr>
            <td style="padding:10px 28px 24px 28px;">
              ${
                discrepancies.length === 0
                  ? `
                <div style="background:#ecfdf5;border:1px solid #a7f3d0;border-radius:10px;padding:24px;text-align:center;">
                  <div style="font-size:16px;font-weight:800;color:#065f46;">Semua Data Sesuai (Match 100%)</div>
                  <p style="margin:6px 0 0 0;font-size:13px;color:#047857;">Tidak ditemukan selisih antara Stock Rill cabang dengan Tarikan MTS pada periode ini.</p>
                </div>`
                  : `
                <div style="overflow-x:auto;border:1px solid #cbd5e1;border-radius:10px;">
                  <table width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;min-width:740px;">
                    <thead>
                      <tr style="background:#f1f5f9;border-bottom:2px solid #cbd5e1;">
                        <th style="padding:10px;font-size:11px;font-weight:700;color:#475569;text-align:center;">No</th>
                        <th style="padding:10px;font-size:11px;font-weight:700;color:#475569;text-align:left;">${rule.scopeType === 'category' ? 'Cabang' : 'Kategori'}</th>
                        <th style="padding:10px;font-size:11px;font-weight:700;color:#475569;text-align:left;">Locator</th>
                        <th style="padding:10px;font-size:11px;font-weight:700;color:#475569;text-align:left;">Kode Produk</th>
                        <th style="padding:10px;font-size:11px;font-weight:700;color:#475569;text-align:left;">Nama Produk</th>
                        <th style="padding:10px;font-size:11px;font-weight:700;color:#475569;text-align:center;">UOM</th>
                        <th style="padding:10px;font-size:11px;font-weight:700;color:#475569;text-align:right;">Stock Rill</th>
                        <th style="padding:10px;font-size:11px;font-weight:700;color:#475569;text-align:right;">Tarikan MTS</th>
                        <th style="padding:10px;font-size:11px;font-weight:700;color:#475569;text-align:right;">Selisih</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${tableRowsHtml}
                    </tbody>
                  </table>
                </div>
                ${
                  hasMoreRows
                    ? `<p style="margin:10px 0 0 0;font-size:12px;color:#b45309;background:#fffbeb;border:1px solid #fde68a;padding:8px 12px;border-radius:8px;">Menampilkan <strong>${MAX_ROWS}</strong> item dengan selisih terbesar dari total <strong>${discrepancies.length}</strong> SKU selisih. Silakan buka menu <strong>Pencocokan Data</strong> di Dashboard WH untuk melihat daftar lengkap atau mengunduh Excel.</p>`
                    : ''
                }
              `
              }
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background:#f8fafc;border-top:1px solid #e2e8f0;padding:16px 28px;font-size:11px;color:#64748b;">
              Email ini dikirim secara otomatis oleh sistem <strong>Dashboard WH</strong> melalui Gmail API berdasarkan rekonsiliasi stok cabang terhadap Google Sheet Data MTS.<br/>
              Harap segera lakukan verifikasi fisik / posting transaksi outstanding apabila terdapat selisih pada locator terkait.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
  `.trim();
}

// ============================================================================
// DISPATCH EXECUTION ENGINE
// ============================================================================
export interface DispatchProgress {
  current: number;
  total: number;
  currentRuleLabel: string;
}

export async function dispatchEmailRules({
  rules,
  dataset,
  accessToken,
  fromEmail,
  skipIfZeroVariance,
  triggerType,
  sentBy,
  onProgress,
  ignoreEnabledFlag = false,
}: {
  rules: EmailRecipientRule[];
  dataset: CompiledDiscrepancyDataset;
  accessToken: string;
  fromEmail?: string | null;
  skipIfZeroVariance: boolean;
  triggerType: 'auto_10am' | 'manual';
  sentBy?: string;
  onProgress?: (progress: DispatchProgress) => void;
  ignoreEnabledFlag?: boolean;
}): Promise<{
  sent: number;
  skipped: number;
  failed: number;
  logs: EmailDeliveryLog[];
}> {
  let sent = 0;
  let skipped = 0;
  let failed = 0;
  const logs: EmailDeliveryLog[] = [];

  const activeRules = rules.filter(
    (r) =>
      (ignoreEnabledFlag || r.enabled) &&
      r.recipients.some((e) => e.trim().includes('@'))
  );

  for (let i = 0; i < activeRules.length; i++) {
    const rule = activeRules[i];
    onProgress?.({
      current: i + 1,
      total: activeRules.length,
      currentRuleLabel: rule.label,
    });

    const { scopedAll, discrepancies } = getItemsForRule(dataset.allItems, rule);

    if (skipIfZeroVariance && discrepancies.length === 0) {
      skipped++;
      const logEntry = await logEmailDelivery({
        dateStr: dataset.reportDateIso,
        ruleId: rule.id,
        ruleLabel: rule.label,
        scopeType: rule.scopeType,
        targetScope: rule.targetScope,
        recipients: rule.recipients,
        discrepancyCount: 0,
        status: 'skipped',
        sentBy: sentBy || fromEmail || 'System',
        triggerType,
      });
      logs.push(logEntry);
      continue;
    }

    try {
      const subject = buildDiscrepancyEmailSubject(
        rule,
        discrepancies.length,
        dataset.reportDateIso
      );
      const htmlBody = buildDiscrepancyEmailHtml(
        rule,
        scopedAll,
        discrepancies,
        dataset.reportDateIso
      );

      const gmailRes = await sendGmailMessage({
        accessToken,
        to: rule.recipients,
        subject,
        htmlBody,
        fromEmail,
      });

      sent++;
      const logEntry = await logEmailDelivery({
        dateStr: dataset.reportDateIso,
        ruleId: rule.id,
        ruleLabel: rule.label,
        scopeType: rule.scopeType,
        targetScope: rule.targetScope,
        recipients: rule.recipients,
        discrepancyCount: discrepancies.length,
        status: 'sent',
        messageId: gmailRes.id,
        sentBy: sentBy || fromEmail || 'System',
        triggerType,
      });
      logs.push(logEntry);

      // Gentle throttle between Gmail API calls
      if (i < activeRules.length - 1) {
        await new Promise((r) => setTimeout(r, 250));
      }
    } catch (err: any) {
      failed++;
      const logEntry = await logEmailDelivery({
        dateStr: dataset.reportDateIso,
        ruleId: rule.id,
        ruleLabel: rule.label,
        scopeType: rule.scopeType,
        targetScope: rule.targetScope,
        recipients: rule.recipients,
        discrepancyCount: discrepancies.length,
        status: 'error',
        errorMessage: err?.message || 'Gagal mengirim email via Gmail API',
        sentBy: sentBy || fromEmail || 'System',
        triggerType,
      });
      logs.push(logEntry);

      // Stop early if token became invalid/revoked
      if (
        String(err?.message || '')
          .toLowerCase()
          .includes('kedaluwarsa') ||
        String(err?.message || '')
          .toLowerCase()
          .includes('ditolak')
      ) {
        break;
      }
    }
  }

  logAudit(
    sentBy || 'System',
    'EmailAutomation',
    triggerType === 'auto_10am' ? 'AUTO_DISPATCH_10AM' : 'MANUAL_DISPATCH',
    `Terkirim: ${sent}, Dilewati: ${skipped}, Gagal: ${failed} (Periode ${dataset.reportDateIso})`
  ).catch(() => {});

  return { sent, skipped, failed, logs };
}
