import { useState, useEffect, useMemo, memo, useCallback, type FormEvent } from 'react';
import {
  Warehouse,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Download,
  Lock,
  Pencil,
  Eye,
  X,
  CheckCircle2,
  AlertTriangle,
  Layers,
  Package,
  Clock,
  Loader2,
  Save,
  Info,
} from 'lucide-react';
import {
  RM_CAPACITY_BRANCHES,
  RM_WAREHOUSE_DEFINITIONS,
  canEditWarehouseCapacity,
  type CapacityUnit,
  type RmWarehouseBranch,
  type RmWarehouseDefinition,
} from '../../config/warehouseCapacity';
import type { UserSession } from '../../config/permissions';
import {
  fetchRmWarehouseMtsSnapshot,
  loadWarehouseCapacities,
  saveWarehouseCapacity,
  type MtsLocatorAggregate,
  type MtsLocatorItem,
  type RmWarehouseCapacityMap,
  type RmWarehouseMtsSnapshot,
} from '../../lib/warehouseCapacityService';
import { useToast } from '../../components/ui/Toast';

interface Props {
  area: string;
  activeUsername?: string;
  session?: UserSession;
}

type BranchFilter = 'ALL' | RmWarehouseBranch;
type CalcMode = 'unit_aware' | 'all_uom';

interface ComputedWarehouseRow {
  def: RmWarehouseDefinition;
  capacity: number;
  unit: CapacityUnit;
  notes: string;
  updatedAt: number;
  updatedBy: string;
  updatedByRole: string;
  usedInUnit: number;
  totalKg: number;
  totalAllUom: number;
  totalSkuRows: number;
  totalNonZeroSku: number;
  utilizationPct: number | null;
  remainingInUnit: number | null;
  status: 'unconfigured' | 'safe' | 'warning' | 'overload';
  locatorRows: Array<{
    locator: string;
    aggregate: MtsLocatorAggregate | null;
    kgQty: number;
    allUomQty: number;
    skuCount: number;
    nonZeroSkuCount: number;
    otherUoms: Array<{ uom: string; qty: number }>;
  }>;
  allItems: MtsLocatorItem[];
}

function formatNum(val: number, maxDecimals = 2): string {
  if (!Number.isFinite(val)) return '0';
  return val.toLocaleString('id-ID', {
    minimumFractionDigits: Math.abs(val % 1) > 0.0001 ? 2 : 0,
    maximumFractionDigits: maxDecimals,
  });
}

function formatDateTime(ts: number): string {
  if (!ts) return '-';
  try {
    return new Intl.DateTimeFormat('id-ID', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(ts));
  } catch {
    return '-';
  }
}

const STATUS_META: Record<
  ComputedWarehouseRow['status'],
  { label: string; badgeClass: string; barClass: string }
> = {
  unconfigured: {
    label: 'Kapasitas Belum Diatur',
    badgeClass: 'bg-slate-100 text-slate-600 border-slate-200',
    barClass: 'bg-slate-300',
  },
  safe: {
    label: 'Aman',
    badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    barClass: 'bg-emerald-500',
  },
  warning: {
    label: 'Hampir Penuh',
    badgeClass: 'bg-amber-50 text-amber-700 border-amber-200',
    barClass: 'bg-amber-500',
  },
  overload: {
    label: 'Over Kapasitas',
    badgeClass: 'bg-rose-50 text-rose-700 border-rose-200',
    barClass: 'bg-rose-600',
  },
};

function KapasitasGudangRM({ area, activeUsername = '', session }: Props) {
  const { showToast } = useToast();

  const canEdit = useMemo(
    () => canEditWarehouseCapacity(session, activeUsername),
    [session, activeUsername]
  );

  const isAreaLockedToSingleBranch = useMemo(() => {
    if (session?.role === 'ADMIN_AREA') {
      return RM_CAPACITY_BRANCHES.includes(session.allowedArea as RmWarehouseBranch);
    }
    return false;
  }, [session]);

  const initialBranch = useMemo<BranchFilter>(() => {
    if (RM_CAPACITY_BRANCHES.includes(area as RmWarehouseBranch)) {
      return area as RmWarehouseBranch;
    }
    return 'ALL';
  }, [area]);

  const [branchFilter, setBranchFilter] = useState<BranchFilter>(initialBranch);
  const [searchQuery, setSearchQuery] = useState('');
  const [calcMode, setCalcMode] = useState<CalcMode>('unit_aware');

  const [capacities, setCapacities] = useState<RmWarehouseCapacityMap>({});
  const [mtsSnapshot, setMtsSnapshot] = useState<RmWarehouseMtsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshingMts, setRefreshingMts] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Edit Capacity Modal State (Super Admin & HQ Admin only)
  const [editingWarehouse, setEditingWarehouse] = useState<ComputedWarehouseRow | null>(null);
  const [editCapacityInput, setEditCapacityInput] = useState('');
  const [editUnitInput, setEditUnitInput] = useState<CapacityUnit>('Kg');
  const [editNotesInput, setEditNotesInput] = useState('');
  const [savingCapacity, setSavingCapacity] = useState(false);

  // Inspect Locator/Warehouse SKU Detail Drawer/Modal State
  const [inspectTarget, setInspectTarget] = useState<{
    title: string;
    subtitle: string;
    items: MtsLocatorItem[];
  } | null>(null);
  const [inspectSearch, setInspectSearch] = useState('');

  // Sync branch filter if topbar area changes into Jakarta/Karawang/Semarang or All Cabang
  useEffect(() => {
    if (RM_CAPACITY_BRANCHES.includes(area as RmWarehouseBranch)) {
      setBranchFilter(area as RmWarehouseBranch);
    } else if (area === 'All Cabang' || area === 'HQ') {
      setBranchFilter('ALL');
    }
  }, [area]);

  const loadInitialData = useCallback(async (forceFreshMts = false) => {
    try {
      if (forceFreshMts) {
        setRefreshingMts(true);
      } else {
        setLoading(true);
      }
      setError(null);

      const [capMap, snapshot] = await Promise.all([
        loadWarehouseCapacities(),
        fetchRmWarehouseMtsSnapshot(forceFreshMts),
      ]);

      setCapacities(capMap);
      setMtsSnapshot(snapshot);
    } catch (err: any) {
      console.error('Failed to load RM warehouse capacity data:', err);
      setError(err?.message || 'Gagal memuat data kapasitas gudang dari Data MTS (ERP).');
    } finally {
      setLoading(false);
      setRefreshingMts(false);
    }
  }, []);

  useEffect(() => {
    loadInitialData(false);
  }, [loadInitialData]);

  const computedWarehouses = useMemo<ComputedWarehouseRow[]>(() => {
    return RM_WAREHOUSE_DEFINITIONS.map((def) => {
      const stored = capacities[def.id];
      const capacity = stored ? stored.capacity : 0;
      const unit: CapacityUnit = stored ? stored.unit : def.defaultUnit;
      const notes = stored?.notes || '';
      const updatedAt = stored?.updatedAt || 0;
      const updatedBy = stored?.updatedBy || '';
      const updatedByRole = stored?.updatedByRole || '';

      let totalKg = 0;
      let totalAllUom = 0;
      let totalSkuRows = 0;
      let totalNonZeroSku = 0;
      const allItems: MtsLocatorItem[] = [];

      const locatorRows = def.locators.map((loc) => {
        const norm = loc.trim().toUpperCase();
        const agg = mtsSnapshot?.byLocator[norm] || null;
        const kgQty = agg ? agg.kgQty : 0;
        const allUomQty = agg ? agg.allUomQty : 0;
        const skuCount = agg ? agg.skuCount : 0;
        const nonZeroSkuCount = agg ? agg.nonZeroSkuCount : 0;

        totalKg += kgQty;
        totalAllUom += allUomQty;
        totalSkuRows += skuCount;
        totalNonZeroSku += nonZeroSkuCount;
        if (agg?.items?.length) {
          allItems.push(...agg.items);
        }

        const otherUoms = agg
          ? Object.entries(agg.uomTotals)
              .filter(([uom]) => {
                const u = uom.trim().toLowerCase();
                return u !== 'kilo gram' && u !== 'kilogram' && u !== 'kg' && u !== 'kgs';
              })
              .map(([uom, qty]) => ({ uom, qty: Number(qty) || 0 }))
              .filter((x) => Math.abs(x.qty) > 0.0001)
          : [];

        return {
          locator: loc,
          aggregate: agg,
          kgQty,
          allUomQty,
          skuCount,
          nonZeroSkuCount,
          otherUoms,
        };
      });

      allItems.sort((a, b) => b.lastQty - a.lastQty);

      // Compute occupancy in the configured unit
      let usedInUnit = 0;
      if (calcMode === 'all_uom' || unit === 'Qty') {
        usedInUnit = totalAllUom;
      } else if (unit === 'Ton') {
        usedInUnit = totalKg / 1000;
      } else {
        usedInUnit = totalKg;
      }

      let utilizationPct: number | null = null;
      let remainingInUnit: number | null = null;
      let status: ComputedWarehouseRow['status'] = 'unconfigured';

      if (capacity > 0) {
        utilizationPct = (usedInUnit / capacity) * 100;
        remainingInUnit = capacity - usedInUnit;
        if (utilizationPct >= 100) {
          status = 'overload';
        } else if (utilizationPct >= 75) {
          status = 'warning';
        } else {
          status = 'safe';
        }
      }

      return {
        def,
        capacity,
        unit,
        notes,
        updatedAt,
        updatedBy,
        updatedByRole,
        usedInUnit,
        totalKg,
        totalAllUom,
        totalSkuRows,
        totalNonZeroSku,
        utilizationPct,
        remainingInUnit,
        status,
        locatorRows,
        allItems,
      };
    });
  }, [capacities, mtsSnapshot, calcMode]);

  const filteredWarehouses = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return computedWarehouses.filter((row) => {
      if (branchFilter !== 'ALL' && row.def.branch !== branchFilter) {
        return false;
      }
      if (!q) return true;
      const matchesWarehouse =
        row.def.warehouseName.toLowerCase().includes(q) ||
        row.def.branch.toLowerCase().includes(q) ||
        row.def.locators.some((l) => l.toLowerCase().includes(q)) ||
        row.notes.toLowerCase().includes(q);
      if (matchesWarehouse) return true;
      return row.allItems.some(
        (item) =>
          item.sku.toLowerCase().includes(q) || item.name.toLowerCase().includes(q)
      );
    });
  }, [computedWarehouses, branchFilter, searchQuery]);

  // Group filtered warehouses by branch for clear hierarchy
  const groupedByBranch = useMemo(() => {
    const order: RmWarehouseBranch[] = ['Jakarta', 'Karawang', 'Semarang'];
    return order
      .map((branch) => ({
        branch,
        warehouses: filteredWarehouses.filter((w) => w.def.branch === branch),
      }))
      .filter((g) => g.warehouses.length > 0);
  }, [filteredWarehouses]);

  // Global KPI Summary across visible warehouses (normalized to Kg for totals when possible)
  const kpiSummary = useMemo(() => {
    let totalCapacityKg = 0;
    let totalUsedKg = 0;
    let configuredCount = 0;
    let criticalCount = 0;
    let overloadCount = 0;
    let warningCount = 0;

    for (const w of filteredWarehouses) {
      const capInKg = w.unit === 'Ton' ? w.capacity * 1000 : w.capacity;
      if (w.capacity > 0) {
        configuredCount += 1;
        totalCapacityKg += capInKg;
      }
      totalUsedKg += calcMode === 'all_uom' ? w.totalAllUom : w.totalKg;
      if (w.status === 'overload') {
        overloadCount += 1;
        criticalCount += 1;
      } else if (w.status === 'warning') {
        warningCount += 1;
        criticalCount += 1;
      }
    }

    const avgUtilization =
      totalCapacityKg > 0 ? (totalUsedKg / totalCapacityKg) * 100 : null;

    return {
      totalWarehouses: filteredWarehouses.length,
      configuredCount,
      totalCapacityKg,
      totalUsedKg,
      avgUtilization,
      criticalCount,
      overloadCount,
      warningCount,
    };
  }, [filteredWarehouses, calcMode]);

  const openEditModal = (row: ComputedWarehouseRow) => {
    if (!canEdit) return;
    setEditingWarehouse(row);
    setEditCapacityInput(row.capacity > 0 ? String(row.capacity) : '');
    setEditUnitInput(row.unit);
    setEditNotesInput(row.notes);
  };

  const handleSaveCapacity = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingWarehouse || !canEdit) return;

    const cleanStr = editCapacityInput.trim().replace(',', '.');
    const parsed = cleanStr === '' ? 0 : Number(cleanStr);
    if (!Number.isFinite(parsed) || parsed < 0) {
      showToast('Masukkan angka kapasitas yang valid (0 atau lebih).', 'warning');
      return;
    }

    setSavingCapacity(true);
    try {
      const editorRole: 'SUPER_ADMIN' | 'HQ' =
        session?.role === 'HQ' ? 'HQ' : 'SUPER_ADMIN';

      const { record, syncedToCloud } = await saveWarehouseCapacity({
        warehouseId: editingWarehouse.def.id,
        capacity: parsed,
        unit: editUnitInput,
        notes: editNotesInput,
        updatedBy: activeUsername || session?.label || editorRole,
        updatedByRole: editorRole,
      });

      setCapacities((prev) => ({
        ...prev,
        [record.id]: record,
      }));
      setEditingWarehouse(null);
      showToast(
        syncedToCloud
          ? `Kapasitas ${record.warehouseName} (${record.branch}) berhasil disimpan.`
          : `Kapasitas ${record.warehouseName} (${record.branch}) disimpan secara lokal.`,
        'success'
      );
    } catch (err: any) {
      showToast(err?.message || 'Gagal menyimpan kapasitas gudang.', 'error');
    } finally {
      setSavingCapacity(false);
    }
  };

  const handleExportExcel = async () => {
    try {
      const XLSX = await import('xlsx');
      const summarySheetData = filteredWarehouses.map((w) => ({
        Cabang: w.def.branch,
        'Kode Gudang': w.def.warehouseCode,
        'Nama Gudang': w.def.warehouseName,
        'Daftar Locator MTS': w.def.locators.join(', '),
        'Stok Terisi (Unit)': Number(w.usedInUnit.toFixed(2)),
        'Stok Kg (MTS)': Number(w.totalKg.toFixed(2)),
        'Kapasitas Maks': w.capacity,
        Satuan: w.unit,
        'Sisa Kapasitas':
          w.remainingInUnit !== null ? Number(w.remainingInUnit.toFixed(2)) : '-',
        'Okupansi (%)':
          w.utilizationPct !== null ? Number(w.utilizationPct.toFixed(1)) : '-',
        Status: STATUS_META[w.status].label,
        Catatan: w.notes || '-',
        'Diupdate Oleh': w.updatedBy || '-',
        'Waktu Update': w.updatedAt ? formatDateTime(w.updatedAt) : '-',
      }));

      const locatorSheetData = filteredWarehouses.flatMap((w) =>
        w.locatorRows.map((lr) => ({
          Cabang: w.def.branch,
          Gudang: w.def.warehouseName,
          Locator: lr.locator,
          'Total Kilo Gram': Number(lr.kgQty.toFixed(2)),
          'Total Semua UOM': Number(lr.allUomQty.toFixed(2)),
          'UOM Non-Kg':
            lr.otherUoms.length > 0
              ? lr.otherUoms.map((u) => `${formatNum(u.qty)} ${u.uom}`).join('; ')
              : '-',
          'Jumlah Baris SKU': lr.skuCount,
          'SKU Stok > 0': lr.nonZeroSkuCount,
        }))
      );

      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(
        wb,
        XLSX.utils.json_to_sheet(summarySheetData),
        'Ringkasan Kapasitas'
      );
      XLSX.utils.book_append_sheet(
        wb,
        XLSX.utils.json_to_sheet(locatorSheetData),
        'Detail Locator MTS'
      );
      XLSX.writeFile(
        wb,
        `Kapasitas_Gudang_RM_${branchFilter}_${new Date().toISOString().split('T')[0]}.xlsx`
      );
      showToast('Laporan Excel kapasitas gudang RM berhasil diunduh.', 'success');
    } catch (err: any) {
      showToast(err?.message || 'Gagal mengekspor data ke Excel.', 'error');
    }
  };

  const inspectFilteredItems = useMemo(() => {
    if (!inspectTarget) return [];
    const q = inspectSearch.trim().toLowerCase();
    if (!q) return inspectTarget.items;
    return inspectTarget.items.filter(
      (it) =>
        it.sku.toLowerCase().includes(q) ||
        it.name.toLowerCase().includes(q) ||
        it.locator.toLowerCase().includes(q) ||
        it.uom.toLowerCase().includes(q)
    );
  }, [inspectTarget, inspectSearch]);

  return (
    <div className="space-y-6">
      {/* Header Toolbar */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-slate-900 text-white flex items-center justify-center shrink-0">
              <Warehouse className="w-4.5 h-4.5" />
            </div>
            <div>
              <h1 className="text-lg sm:text-xl font-bold text-slate-900 tracking-tight">
                Monitoring Kapasitas Gudang Raw Material
              </h1>
              <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
                Cabang Jakarta, Karawang, dan Semarang &middot; Realisasi stok locator ditarik langsung dari{' '}
                <span className="font-semibold text-slate-700">Data MTS (ERP)</span>
              </p>
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-slate-500">
            <span className="inline-flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 text-slate-400" />
              Sinkron MTS:{' '}
              <strong className="text-slate-700 font-semibold tabular-nums">
                {mtsSnapshot?.pulledAt || (loading ? 'Memuat...' : 'Live Feed')}
              </strong>
            </span>
            {mtsSnapshot?.periode && (
              <span className="inline-flex items-center gap-1.5">
                <span>Periode:</span>
                <strong className="text-slate-700 font-semibold">{mtsSnapshot.periode}</strong>
              </span>
            )}
            <span className="inline-flex items-center gap-1.5">
              {canEdit ? (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                  <span className="text-emerald-700 font-medium">
                    Akses Editor Kapasitas Aktif ({session?.role === 'HQ' ? 'HQ Admin' : 'Super Admin'})
                  </span>
                </>
              ) : (
                <>
                  <Lock className="w-3.5 h-3.5 text-slate-400" />
                  <span>
                    Mode Lihat Saja &mdash; Edit kapasitas khusus Super Admin &amp; HQ Admin
                  </span>
                </>
              )}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleExportExcel}
            disabled={loading || filteredWarehouses.length === 0}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs sm:text-sm font-semibold transition-colors disabled:opacity-50 cursor-pointer"
          >
            <Download className="w-4 h-4 text-emerald-600" />
            <span>Export Excel</span>
          </button>
          <button
            type="button"
            onClick={() => loadInitialData(true)}
            disabled={loading || refreshingMts}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs sm:text-sm font-semibold transition-colors disabled:opacity-60 cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${refreshingMts ? 'animate-spin' : ''}`} />
            <span>{refreshingMts ? 'Menyegarkan MTS...' : 'Segarkan Data MTS'}</span>
          </button>
        </div>
      </div>

      {/* Filter & Branch Segmented Control */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col xl:flex-row xl:items-center justify-between gap-3">
        {/* Branch Switcher */}
        <div className="flex flex-wrap items-center gap-1.5 bg-slate-100 p-1 rounded-lg self-start">
          {!isAreaLockedToSingleBranch && (
            <button
              type="button"
              onClick={() => setBranchFilter('ALL')}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                branchFilter === 'ALL'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Semua (3 Cabang)
            </button>
          )}
          {RM_CAPACITY_BRANCHES.map((b) => {
            const disabled = isAreaLockedToSingleBranch && area !== b;
            if (disabled) return null;
            return (
              <button
                key={b}
                type="button"
                onClick={() => setBranchFilter(b)}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                  branchFilter === b
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {b}
              </button>
            );
          })}
        </div>

        {/* Search + Calculation Mode */}
        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 flex-1 xl:justify-end">
          <div className="relative w-full sm:w-72">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cari gudang, locator, atau SKU..."
              className="w-full pl-9 pr-8 py-2 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:outline-none focus:ring-2 focus:ring-slate-900/10 focus:border-slate-400"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                aria-label="Hapus pencarian"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <SlidersHorizontal className="w-3.5 h-3.5 text-slate-400 hidden sm:block" />
            <select
              value={calcMode}
              onChange={(e) => setCalcMode(e.target.value as CalcMode)}
              aria-label="Mode perhitungan UOM"
              className="px-3 py-2 text-xs sm:text-sm font-medium bg-slate-50 border border-slate-200 rounded-lg text-slate-700 focus:outline-none focus:border-slate-400"
            >
              <option value="unit_aware">Basis Kilo Gram (RM)</option>
              <option value="all_uom">Gabungan Semua UOM</option>
            </select>
          </div>
        </div>
      </div>

      {/* Error State */}
      {error && (
        <div className="bg-rose-50 border border-rose-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-rose-800">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
            <div className="text-xs sm:text-sm">
              <div className="font-semibold">Gagal Memuat Data MTS</div>
              <p className="text-rose-700 mt-0.5">{error}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => loadInitialData(true)}
            className="px-3.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold shrink-0 cursor-pointer"
          >
            Coba Lagi
          </button>
        </div>
      )}

      {/* KPI Strip */}
      {loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((idx) => (
            <div
              key={idx}
              className="bg-white border border-slate-200 rounded-xl p-4 animate-pulse space-y-3"
            >
              <div className="h-3 w-28 bg-slate-200 rounded" />
              <div className="h-7 w-36 bg-slate-200 rounded" />
              <div className="h-3 w-24 bg-slate-100 rounded" />
            </div>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <div className="text-xs font-semibold text-slate-500">
              Total Kapasitas Terpasang
            </div>
            <div className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
              {kpiSummary.totalCapacityKg > 0
                ? `${formatNum(kpiSummary.totalCapacityKg, 0)} Kg`
                : 'Belum Diatur'}
            </div>
            <div className="mt-1.5 text-xs text-slate-500">
              {kpiSummary.configuredCount} dari {kpiSummary.totalWarehouses} gudang memiliki target
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <div className="text-xs font-semibold text-slate-500">
              Total Stok Terisi (Data MTS)
            </div>
            <div className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
              {formatNum(kpiSummary.totalUsedKg, 2)}{' '}
              <span className="text-sm font-semibold text-slate-500">
                {calcMode === 'all_uom' ? 'Qty' : 'Kg'}
              </span>
            </div>
            <div className="mt-1.5 text-xs text-slate-500">
              Agregasi Last Qty locator RM terpilih
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <div className="text-xs font-semibold text-slate-500">
              Rata-rata Okupansi Gudang
            </div>
            <div className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
              {kpiSummary.avgUtilization !== null
                ? `${kpiSummary.avgUtilization.toFixed(1)}%`
                : '-'}
            </div>
            <div className="mt-1.5 text-xs text-slate-500">
              {kpiSummary.avgUtilization !== null
                ? kpiSummary.avgUtilization >= 100
                  ? 'Melebihi total kapasitas'
                  : kpiSummary.avgUtilization >= 75
                  ? 'Mendekati batas kapasitas'
                  : 'Ruang simpan masih tersedia'
                : 'Atur kapasitas untuk menghitung %'}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <div className="text-xs font-semibold text-slate-500">
              Gudang Perlu Perhatian
            </div>
            <div className="mt-2 flex items-baseline gap-2">
              <span
                className={`text-2xl font-bold font-mono tabular-nums ${
                  kpiSummary.overloadCount > 0
                    ? 'text-rose-600'
                    : kpiSummary.warningCount > 0
                    ? 'text-amber-600'
                    : 'text-emerald-600'
                }`}
              >
                {kpiSummary.criticalCount}
              </span>
              <span className="text-xs font-medium text-slate-500">
                gudang (&ge; 75% atau over)
              </span>
            </div>
            <div className="mt-1.5 text-xs text-slate-500">
              {kpiSummary.overloadCount} over kapasitas &middot; {kpiSummary.warningCount} hampir penuh
            </div>
          </div>
        </div>
      )}

      {/* Main Content: Loading Skeleton vs Empty vs Branch Sections */}
      {loading ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {[1, 2, 3, 4].map((idx) => (
            <div
              key={idx}
              className="bg-white border border-slate-200 rounded-xl p-5 animate-pulse space-y-4"
            >
              <div className="flex justify-between">
                <div className="h-5 w-40 bg-slate-200 rounded" />
                <div className="h-6 w-24 bg-slate-100 rounded" />
              </div>
              <div className="h-3 w-full bg-slate-100 rounded" />
              <div className="space-y-2 pt-2">
                <div className="h-8 w-full bg-slate-50 rounded" />
                <div className="h-8 w-full bg-slate-50 rounded" />
              </div>
            </div>
          ))}
        </div>
      ) : groupedByBranch.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-12 text-center">
          <Package className="w-10 h-10 text-slate-300 mx-auto mb-3" />
          <h3 className="text-sm font-semibold text-slate-800">
            Tidak ada gudang atau locator yang sesuai filter
          </h3>
          <p className="text-xs text-slate-500 mt-1">
            Coba bersihkan kata kunci pencarian atau pilih cabang lain.
          </p>
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="mt-4 px-3.5 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-semibold cursor-pointer"
            >
              Reset Pencarian
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-8">
          {groupedByBranch.map((group) => {
            const branchKgTotal = group.warehouses.reduce((s, w) => s + w.totalKg, 0);
            const branchCapKgTotal = group.warehouses.reduce(
              (s, w) => s + (w.unit === 'Ton' ? w.capacity * 1000 : w.capacity),
              0
            );

            return (
              <section key={group.branch} className="space-y-4">
                {/* Branch Section Header */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2 border-b border-slate-200">
                  <div className="flex items-center gap-2.5">
                    <h2 className="text-base font-bold text-slate-900">
                      Cabang {group.branch}
                    </h2>
                    <span className="text-xs font-medium text-slate-500">
                      {group.warehouses.length} Gudang Raw Material
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600 tabular-nums">
                    <span>
                      Total Stok RM:{' '}
                      <strong className="font-mono text-slate-900">
                        {formatNum(branchKgTotal, 2)} Kg
                      </strong>
                    </span>
                    {branchCapKgTotal > 0 && (
                      <span>
                        Kapasitas Cabang:{' '}
                        <strong className="font-mono text-slate-900">
                          {formatNum(branchCapKgTotal, 0)} Kg
                        </strong>
                      </span>
                    )}
                  </div>
                </div>

                {/* Warehouse Cards Grid */}
                <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
                  {group.warehouses.map((w) => {
                    const meta = STATUS_META[w.status];
                    const barWidth =
                      w.utilizationPct !== null
                        ? Math.min(100, Math.max(2, w.utilizationPct))
                        : 0;

                    return (
                      <article
                        key={w.def.id}
                        className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col"
                      >
                        {/* Card Header */}
                        <div className="p-5 pb-4 flex items-start justify-between gap-3 border-b border-slate-100">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="inline-flex items-center justify-center px-2 py-0.5 rounded bg-slate-900 text-white text-xs font-bold font-mono">
                                {w.def.warehouseCode}
                              </span>
                              <h3 className="text-base font-bold text-slate-900">
                                {w.def.warehouseName}
                              </h3>
                              <span
                                className={`inline-flex items-center px-2 py-0.5 rounded border text-[11px] font-semibold ${meta.badgeClass}`}
                              >
                                {meta.label}
                              </span>
                            </div>
                            <p className="mt-1.5 text-xs text-slate-500">
                              Cabang {w.def.branch} &middot; {w.def.locators.length} Locator &middot;{' '}
                              {w.totalNonZeroSku} SKU aktif ({w.totalSkuRows} baris MTS)
                            </p>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                setInspectSearch('');
                                setInspectTarget({
                                  title: `${w.def.warehouseName} — Cabang ${w.def.branch}`,
                                  subtitle: `${w.def.locators.join(', ')}`,
                                  items: w.allItems,
                                });
                              }}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors cursor-pointer"
                              title="Lihat detail SKU di gudang ini"
                            >
                              <Eye className="w-3.5 h-3.5 text-slate-500" />
                              <span>SKU</span>
                            </button>

                            {canEdit && (
                              <button
                                type="button"
                                onClick={() => openEditModal(w)}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold transition-colors cursor-pointer"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                                <span>Atur Kapasitas</span>
                              </button>
                            )}
                          </div>
                        </div>

                        {/* Occupancy Summary & Progress Bar */}
                        <div className="px-5 py-4 bg-slate-50/60 border-b border-slate-100 space-y-3">
                          <div className="grid grid-cols-3 gap-3">
                            <div>
                              <div className="text-[11px] font-medium text-slate-500">
                                Terisi (MTS)
                              </div>
                              <div className="mt-0.5 text-sm sm:text-base font-bold text-slate-900 font-mono tabular-nums">
                                {formatNum(w.usedInUnit, 2)}{' '}
                                <span className="text-xs font-semibold text-slate-500">
                                  {w.unit}
                                </span>
                              </div>
                            </div>

                            <div>
                              <div className="text-[11px] font-medium text-slate-500">
                                Kapasitas Maks
                              </div>
                              <div className="mt-0.5 text-sm sm:text-base font-bold text-slate-900 font-mono tabular-nums">
                                {w.capacity > 0 ? (
                                  <>
                                    {formatNum(w.capacity, 2)}{' '}
                                    <span className="text-xs font-semibold text-slate-500">
                                      {w.unit}
                                    </span>
                                  </>
                                ) : (
                                  <span className="text-slate-400 font-sans font-medium text-xs">
                                    Belum diatur
                                  </span>
                                )}
                              </div>
                            </div>

                            <div>
                              <div className="text-[11px] font-medium text-slate-500">
                                {w.remainingInUnit !== null && w.remainingInUnit < 0
                                  ? 'Kelebihan'
                                  : 'Sisa Ruang'}
                              </div>
                              <div
                                className={`mt-0.5 text-sm sm:text-base font-bold font-mono tabular-nums ${
                                  w.remainingInUnit === null
                                    ? 'text-slate-400'
                                    : w.remainingInUnit < 0
                                    ? 'text-rose-600'
                                    : 'text-emerald-700'
                                }`}
                              >
                                {w.remainingInUnit !== null ? (
                                  <>
                                    {w.remainingInUnit < 0 ? '+' : ''}
                                    {formatNum(Math.abs(w.remainingInUnit), 2)}{' '}
                                    <span className="text-xs font-semibold">
                                      {w.unit}
                                    </span>
                                  </>
                                ) : (
                                  '-'
                                )}
                              </div>
                            </div>
                          </div>

                          <div>
                            <div className="flex items-center justify-between text-xs mb-1.5">
                              <span className="font-medium text-slate-600">
                                Okupansi Gudang
                              </span>
                              <span className="font-mono font-bold tabular-nums text-slate-900">
                                {w.utilizationPct !== null
                                  ? `${w.utilizationPct.toFixed(1)}%`
                                  : 'Target kapasitas belum diset'}
                              </span>
                            </div>
                            <div className="h-2.5 w-full bg-slate-200/80 rounded-full overflow-hidden">
                              <div
                                className={`h-full rounded-full transition-all duration-300 ${meta.barClass}`}
                                style={{ width: `${barWidth}%` }}
                              />
                            </div>
                          </div>
                        </div>

                        {/* Locator Breakdown Table */}
                        <div className="overflow-x-auto flex-1">
                          <table className="w-full text-left border-collapse text-xs">
                            <thead>
                              <tr className="border-b border-slate-100 text-[11px] uppercase tracking-wider text-slate-500 bg-white">
                                <th className="py-2.5 px-5 font-semibold">Locator</th>
                                <th className="py-2.5 px-3 font-semibold text-right">
                                  Stok (Kg)
                                </th>
                                <th className="py-2.5 px-3 font-semibold">UOM Lain</th>
                                <th className="py-2.5 px-5 font-semibold text-right">
                                  SKU
                                </th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                              {w.locatorRows.map((lr) => (
                                <tr
                                  key={lr.locator}
                                  className="hover:bg-slate-50/80 transition-colors"
                                >
                                  <td className="py-2.5 px-5 font-mono font-semibold text-slate-800 whitespace-nowrap">
                                    {lr.locator}
                                  </td>
                                  <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
                                    {formatNum(lr.kgQty, 2)}
                                  </td>
                                  <td className="py-2.5 px-3 text-slate-600">
                                    {lr.otherUoms.length > 0 ? (
                                      <span className="tabular-nums">
                                        {lr.otherUoms
                                          .map((u) => `${formatNum(u.qty, 0)} ${u.uom}`)
                                          .join(', ')}
                                      </span>
                                    ) : (
                                      <span className="text-slate-300">-</span>
                                    )}
                                  </td>
                                  <td className="py-2.5 px-5 text-right whitespace-nowrap">
                                    {lr.skuCount > 0 ? (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setInspectSearch('');
                                          setInspectTarget({
                                            title: `Locator ${lr.locator}`,
                                            subtitle: `${w.def.warehouseName} — Cabang ${w.def.branch}`,
                                            items: lr.aggregate?.items || [],
                                          });
                                        }}
                                        className="font-mono tabular-nums text-indigo-600 hover:text-indigo-800 font-semibold underline decoration-indigo-200 underline-offset-2 cursor-pointer"
                                      >
                                        {lr.nonZeroSkuCount}/{lr.skuCount}
                                      </button>
                                    ) : (
                                      <span className="text-slate-400 font-mono">0</span>
                                    )}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>

                        {/* Card Footer Metadata */}
                        {(w.notes || w.updatedAt > 0) && (
                          <div className="px-5 py-2.5 bg-slate-50 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                            <span className="truncate max-w-xs" title={w.notes}>
                              {w.notes ? `Catatan: ${w.notes}` : ''}
                            </span>
                            {w.updatedAt > 0 && (
                              <span>
                                Update: <strong className="text-slate-700">{w.updatedBy}</strong> (
                                {formatDateTime(w.updatedAt)})
                              </span>
                            )}
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      )}

      {/* Footer Info */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex items-start gap-3 text-xs text-slate-600">
        <Info className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
        <div className="leading-relaxed">
          Data stok tiap locator ditarik secara langsung dari kolom <strong className="text-slate-800">Last Qty</strong> pada feed{' '}
          <strong className="text-slate-800">Data MTS (ERP)</strong>. Locator yang belum memiliki mutasi stok di CSV MTS tetap ditampilkan dengan nilai <span className="font-mono">0</span> agar struktur gudang terjaga. Perubahan angka batas kapasitas gudang hanya dibuka untuk peran <strong className="text-slate-800">Super Admin</strong> dan <strong className="text-slate-800">HQ Admin</strong>.
        </div>
      </div>

      {/* Modal: Atur Kapasitas Gudang (Strictly Super Admin & HQ Admin) */}
      {editingWarehouse && canEdit && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[1px] flex items-center justify-center p-4"
          onClick={() => !savingCapacity && setEditingWarehouse(null)}
        >
          <div
            className="bg-white border border-slate-200 rounded-2xl w-full max-w-md shadow-xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Atur Kapasitas {editingWarehouse.def.warehouseName}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Cabang {editingWarehouse.def.branch} &middot; {editingWarehouse.def.locators.join(', ')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => !savingCapacity && setEditingWarehouse(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveCapacity} className="p-5 space-y-4">
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 flex items-center justify-between text-xs">
                <span className="text-slate-600">Stok MTS Saat Ini:</span>
                <span className="font-mono font-bold text-slate-900 tabular-nums">
                  {formatNum(editingWarehouse.totalKg, 2)} Kg
                  {editingWarehouse.totalAllUom !== editingWarehouse.totalKg &&
                    ` (${formatNum(editingWarehouse.totalAllUom, 2)} All UOM)`}
                </span>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Kapasitas Maksimum
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    required
                    value={editCapacityInput}
                    onChange={(e) => setEditCapacityInput(e.target.value)}
                    placeholder="Contoh: 150000"
                    className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Satuan
                  </label>
                  <select
                    value={editUnitInput}
                    onChange={(e) => setEditUnitInput(e.target.value as CapacityUnit)}
                    className="w-full px-3 py-2 text-sm font-semibold border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
                  >
                    <option value="Kg">Kg</option>
                    <option value="Ton">Ton</option>
                    <option value="Qty">Qty (All)</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Catatan Gudang (Opsional)
                </label>
                <textarea
                  rows={2}
                  maxLength={300}
                  value={editNotesInput}
                  onChange={(e) => setEditNotesInput(e.target.value)}
                  placeholder="Contoh: Area penyimpanan resin & additive utama"
                  className="w-full px-3 py-2 text-xs sm:text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900 resize-none"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingWarehouse(null)}
                  disabled={savingCapacity}
                  className="px-4 py-2 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 text-xs sm:text-sm font-semibold cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={savingCapacity}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs sm:text-sm font-semibold disabled:opacity-60 cursor-pointer"
                >
                  {savingCapacity ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Save className="w-4 h-4" />
                  )}
                  <span>Simpan Kapasitas</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Detail SKU Locator (Data MTS ERP) */}
      {inspectTarget && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[1px] flex items-center justify-center p-4"
          onClick={() => setInspectTarget(null)}
        >
          <div
            className="bg-white border border-slate-200 rounded-2xl w-full max-w-4xl max-h-[85vh] shadow-xl flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-4">
              <div>
                <div className="flex items-center gap-2">
                  <Layers className="w-4 h-4 text-slate-600" />
                  <h3 className="text-base font-bold text-slate-900">{inspectTarget.title}</h3>
                </div>
                <p className="text-xs text-slate-500 mt-0.5">{inspectTarget.subtitle}</p>
              </div>
              <button
                type="button"
                onClick={() => setInspectTarget(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="px-5 py-3 bg-slate-50 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="relative w-full sm:w-80">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={inspectSearch}
                  onChange={(e) => setInspectSearch(e.target.value)}
                  placeholder="Filter kode SKU, nama bahan, locator..."
                  className="w-full pl-9 pr-3 py-1.5 text-xs sm:text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-slate-400"
                />
              </div>
              <div className="text-xs text-slate-500 tabular-nums">
                Menampilkan <strong className="text-slate-800">{inspectFilteredItems.length}</strong>{' '}
                baris SKU dari Data MTS (ERP)
              </div>
            </div>

            <div className="overflow-auto flex-1">
              {inspectFilteredItems.length === 0 ? (
                <div className="py-14 text-center text-xs sm:text-sm text-slate-500">
                  Tidak ada data SKU MTS pada locator ini.
                </div>
              ) : (
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-[11px] uppercase tracking-wider text-slate-500">
                    <tr>
                      <th className="py-2.5 px-4 font-semibold">Locator</th>
                      <th className="py-2.5 px-4 font-semibold">Search Key</th>
                      <th className="py-2.5 px-4 font-semibold">Nama Bahan / Item</th>
                      <th className="py-2.5 px-3 font-semibold">UOM</th>
                      <th className="py-2.5 px-4 font-semibold text-right">Start Qty</th>
                      <th className="py-2.5 px-4 font-semibold text-right">Last Qty</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {inspectFilteredItems.map((it, idx) => (
                      <tr key={`${it.locator}-${it.sku}-${idx}`} className="hover:bg-slate-50">
                        <td className="py-2.5 px-4 font-mono font-semibold text-slate-700 whitespace-nowrap">
                          {it.locator}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-slate-800 whitespace-nowrap">
                          {it.sku}
                        </td>
                        <td className="py-2.5 px-4 text-slate-800 max-w-xs truncate" title={it.name}>
                          {it.name}
                        </td>
                        <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">{it.uom}</td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-500 whitespace-nowrap">
                          {formatNum(it.startQty, 2)}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums font-bold text-slate-900 whitespace-nowrap">
                          {formatNum(it.lastQty, 2)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default memo(KapasitasGudangRM);
