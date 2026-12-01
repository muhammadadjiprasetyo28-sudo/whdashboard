import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  CalendarClock,
  Check,
  CheckCircle2,
  Clock,
  Edit3,
  Eye,
  History,
  Layers,
  Loader2,
  LogOut,
  Mail,
  Power,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  DEFAULT_EMAIL_RULES,
  type EmailAutomationSettings,
  type EmailDeliveryLog,
  type EmailRecipientRule,
} from '../../config/emailRecipients';
import {
  buildDiscrepancyEmailHtml,
  buildDiscrepancyEmailSubject,
  computeAllBranchDiscrepancies,
  dispatchEmailRules,
  getCountdownToSchedule,
  getEmailDeliveryLogs,
  getItemsForRule,
  getJakartaNow,
  getLocalEmailAutomationSettings,
  getLocalEmailDeliveryLogs,
  loadEmailAutomationSettings,
  saveEmailAutomationSettings,
  saveLocalEmailAutomationSettings,
  type CompiledDiscrepancyDataset,
  type DispatchProgress,
} from '../../lib/emailAutomationService';
import {
  getGmailAccessToken,
  getGmailAuthStatus,
  gmailLogout,
  googleGmailSignIn,
  initGmailAuth,
} from '../../lib/gmail';
import { formatToDDMMYYYY } from '../../lib/dateUtils';
import { useToast } from '../../components/ui/Toast';

interface EmailAutomationConsoleProps {
  activeUsername?: string;
  externalSettings?: EmailAutomationSettings | null;
  onSettingsUpdated?: (next: EmailAutomationSettings) => void;
  externalDataset?: CompiledDiscrepancyDataset | null;
  onDatasetUpdated?: (next: CompiledDiscrepancyDataset) => void;
}

type ConfirmModalState = {
  type: 'send_emails';
  rules: EmailRecipientRule[];
  isSingleManual: boolean;
  title: string;
  description: string;
} | null;

// Isolated 1-second clock widget so the main 14-row table NEVER re-renders every second
const JakartaClockPanel = memo(function JakartaClockPanel({
  sendTime,
  enabled,
  lastAutoSentDate,
}: {
  sendTime: string;
  enabled: boolean;
  lastAutoSentDate?: string;
}) {
  const [clock, setClock] = useState(() => getJakartaNow());

  useEffect(() => {
    const timer = setInterval(() => {
      setClock(getJakartaNow());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const alreadySentToday = Boolean(
    lastAutoSentDate && lastAutoSentDate === clock.dateIso
  );
  const countdownStr = getCountdownToSchedule(
    sendTime || '10:00',
    alreadySentToday
  );

  return (
    <div className="flex flex-col items-start sm:items-end gap-2 shrink-0">
      <div className="px-3 py-1.5 rounded-xl bg-white/10 border border-white/15 backdrop-blur-xs text-xs font-mono">
        <div className="text-[10px] text-indigo-200 uppercase font-bold">
          Waktu Jakarta (WIB)
        </div>
        <div className="text-sm font-bold text-white">
          {clock.displayDateTime}
        </div>
      </div>
      <span
        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold ${
          alreadySentToday
            ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/30'
            : enabled
            ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-400/30'
            : 'bg-slate-700/60 text-slate-300 border border-slate-600'
        }`}
      >
        <Clock className="w-3 h-3" />
        {alreadySentToday
          ? `Terkirim Hari Ini (${formatToDDMMYYYY(clock.dateIso)})`
          : enabled
          ? `Jadwal Berikutnya: ${countdownStr}`
          : 'Jadwal Otomatis: OFF'}
      </span>
    </div>
  );
});

function GoogleSignInButton({
  onClick,
  disabled,
  label,
}: {
  onClick: () => void;
  disabled: boolean;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="gsi-material-button w-full"
    >
      <div className="gsi-material-button-state" />
      <div className="gsi-material-button-content-wrapper">
        <div className="gsi-material-button-icon">
          <svg
            version="1.1"
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 48 48"
            style={{ display: 'block' }}
          >
            <path
              fill="#EA4335"
              d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
            />
            <path
              fill="#4285F4"
              d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
            />
            <path
              fill="#FBBC05"
              d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
            />
            <path
              fill="#34A853"
              d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
            />
            <path fill="none" d="M0 0h48v48H0z" />
          </svg>
        </div>
        <span className="gsi-material-button-contents">{label}</span>
      </div>
    </button>
  );
}

const EmailAutomationConsole = memo(function EmailAutomationConsole({
  activeUsername = 'Admin',
  externalSettings,
  onSettingsUpdated,
  externalDataset,
  onDatasetUpdated,
}: EmailAutomationConsoleProps) {
  const { showToast } = useToast();

  // Gmail OAuth State
  const [gmailUser, setGmailUser] = useState<User | null>(
    () => getGmailAuthStatus().user
  );
  const [hasGmailToken, setHasGmailToken] = useState<boolean>(
    () => getGmailAuthStatus().hasValidToken
  );
  const [tokenExpiryMins, setTokenExpiryMins] = useState<number>(
    () => getGmailAuthStatus().expiresInMinutes
  );
  const [isSigningInGmail, setIsSigningInGmail] = useState(false);

  // Settings & Rules (instant synchronous hydration from localStorage — zero blocking spinner)
  const [settings, setSettings] = useState<EmailAutomationSettings>(
    () => externalSettings || getLocalEmailAutomationSettings()
  );

  // Discrepancy Data
  const [dataset, setDataset] = useState<CompiledDiscrepancyDataset | null>(
    externalDataset || null
  );
  const [isComputingData, setIsComputingData] = useState(false);

  // Logs (instant hydration from localStorage)
  const [deliveryLogs, setDeliveryLogs] = useState<EmailDeliveryLog[]>(() =>
    getLocalEmailDeliveryLogs(100)
  );
  const [loadingLogs, setLoadingLogs] = useState(false);

  // UI Controls
  const [activeView, setActiveView] = useState<'rules' | 'logs'>('rules');
  const [scopeFilter, setScopeFilter] = useState<'ALL' | 'branch' | 'category'>(
    'ALL'
  );
  const [searchTerm, setSearchTerm] = useState('');

  // Modals
  const [confirmModal, setConfirmModal] = useState<ConfirmModalState>(null);
  const [skipZeroInModal, setSkipZeroInModal] = useState(false);
  const [includeInactiveInBulk, setIncludeInactiveInBulk] = useState(false);
  const [isDispatching, setIsDispatching] = useState(false);
  const [dispatchProgress, setDispatchProgress] =
    useState<DispatchProgress | null>(null);

  // Edit Rule Modal
  const [editingRule, setEditingRule] = useState<EmailRecipientRule | null>(
    null
  );
  const [editEmailsText, setEditEmailsText] = useState('');

  // Preview Email Modal
  const [previewRule, setPreviewRule] = useState<EmailRecipientRule | null>(
    null
  );

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Sync external props
  useEffect(() => {
    if (externalSettings) {
      setSettings(externalSettings);
    }
  }, [externalSettings]);

  useEffect(() => {
    if (externalDataset) {
      setDataset(externalDataset);
    }
  }, [externalDataset]);

  // Listen to Gmail Auth State & gently check token expiry every 30s
  useEffect(() => {
    const syncAuth = () => {
      const st = getGmailAuthStatus();
      setGmailUser(st.user);
      setHasGmailToken(st.hasValidToken);
      setTokenExpiryMins(st.expiresInMinutes);
    };

    const unsub = initGmailAuth(
      (user) => {
        setGmailUser(user);
        syncAuth();
      },
      (user) => {
        setGmailUser(user);
        syncAuth();
      }
    );

    const timer = setInterval(syncAuth, 30000);

    return () => {
      unsub();
      clearInterval(timer);
    };
  }, []);

  // Background Firestore metadata sync (non-blocking)
  const refreshAllMetadata = useCallback(async () => {
    try {
      setLoadingLogs(true);
      const [loadedSettings, loadedLogs] = await Promise.all([
        loadEmailAutomationSettings(),
        getEmailDeliveryLogs(100),
      ]);
      if (!mountedRef.current) return;
      setSettings(loadedSettings);
      onSettingsUpdated?.(loadedSettings);
      setDeliveryLogs(loadedLogs);
    } catch (e) {
      console.error('Error syncing email automation metadata:', e);
    } finally {
      if (mountedRef.current) {
        setLoadingLogs(false);
      }
    }
  }, [onSettingsUpdated]);

  useEffect(() => {
    refreshAllMetadata();
  }, []);

  const handleComputeDiscrepancies = useCallback(
    async (silent = false, forceFresh = false) => {
      try {
        setIsComputingData(true);
        const compiled = await computeAllBranchDiscrepancies(
          getJakartaNow().dateIso,
          forceFresh
        );
        if (!mountedRef.current) return compiled;
        setDataset(compiled);
        onDatasetUpdated?.(compiled);
        if (!silent) {
          if (compiled.failedAreas.length > 0) {
            showToast(
              `Sinkronisasi selesai (${compiled.discrepantItems.length} SKU selisih). ${compiled.failedAreas.length} cabang timeout: ${compiled.failedAreas.join(', ')}.`,
              'warning'
            );
          } else {
            showToast(
              `Sinkronisasi selesai: ditemukan ${compiled.discrepantItems.length} SKU selisih di seluruh cabang.`,
              'success'
            );
          }
        }
        return compiled;
      } catch (err: any) {
        if (!silent) {
          showToast(
            err?.message || 'Gagal menghitung selisih stok dari Google Sheets.',
            'error'
          );
        }
        return null;
      } finally {
        if (mountedRef.current) {
          setIsComputingData(false);
        }
      }
    },
    [onDatasetUpdated, showToast]
  );

  // Fast initial load using cached sheet data (forceFresh = false)
  useEffect(() => {
    if (!dataset && !isComputingData) {
      handleComputeDiscrepancies(true, false);
    }
  }, []);

  const handleGmailConnect = async () => {
    try {
      setIsSigningInGmail(true);
      const res = await googleGmailSignIn();
      if (res) {
        setGmailUser(res.user);
        setHasGmailToken(true);
        setTokenExpiryMins(55);
        showToast(
          `Gmail berhasil terhubung sebagai ${res.user.email || 'Pengguna Google'}`,
          'success'
        );
      }
    } catch (err: any) {
      const msg =
        err?.code === 'auth/popup-closed-by-user'
          ? 'Jendela login Google ditutup sebelum selesai.'
          : err?.message || 'Gagal menghubungkan akun Gmail.';
      showToast(msg, 'error');
    } finally {
      setIsSigningInGmail(false);
    }
  };

  const handleGmailDisconnect = async () => {
    await gmailLogout();
    setGmailUser(null);
    setHasGmailToken(false);
    setTokenExpiryMins(0);
    showToast('Koneksi Gmail telah diputuskan.', 'info');
  };

  // Instant optimistic persistence: UI & localStorage update synchronously (<5ms), Firestore syncs in background
  const persistSettingsOptimistic = useCallback(
    (next: EmailAutomationSettings) => {
      const savedLocal = saveLocalEmailAutomationSettings({
        ...next,
        updatedBy: activeUsername,
      });
      setSettings(savedLocal);
      onSettingsUpdated?.(savedLocal);

      // Async Firestore sync (non-blocking)
      saveEmailAutomationSettings(savedLocal).catch((err) => {
        console.warn('Background Firestore sync skipped:', err);
      });

      return savedLocal;
    },
    [activeUsername, onSettingsUpdated]
  );

  const handleToggleGlobalSchedule = () => {
    const nextEnabled = !settings.enabled;
    persistSettingsOptimistic({ ...settings, enabled: nextEnabled });
    showToast(
      nextEnabled
        ? `Jadwal otomatis ${settings.sendTime || '10:00'} WIB diaktifkan (ON).`
        : 'Jadwal otomatis 10:00 WIB dinonaktifkan (OFF).',
      nextEnabled ? 'success' : 'info'
    );
  };

  const handleToggleRuleEnabled = (ruleId: string) => {
    const targetRule = settings.rules.find((r) => r.id === ruleId);
    if (!targetRule) return;
    const nextEnabled = !targetRule.enabled;
    const nextRules = settings.rules.map((r) =>
      r.id === ruleId ? { ...r, enabled: nextEnabled } : r
    );
    persistSettingsOptimistic({ ...settings, rules: nextRules });
    showToast(
      `Jadwal ${targetRule.label}: ${nextEnabled ? 'ON' : 'OFF'}`,
      nextEnabled ? 'success' : 'info'
    );
  };

  const handleSaveEditedRule = () => {
    if (!editingRule) return;
    const parsedEmails = editEmailsText
      .split(/[,;\n]+/)
      .map((s) => s.trim())
      .filter((s) => s.includes('@'));

    if (parsedEmails.length === 0) {
      showToast('Masukkan minimal satu alamat email yang valid.', 'error');
      return;
    }

    const nextRules = settings.rules.map((r) =>
      r.id === editingRule.id ? { ...r, recipients: parsedEmails } : r
    );
    persistSettingsOptimistic({ ...settings, rules: nextRules });
    setEditingRule(null);
    showToast(`Penerima untuk ${editingRule.label} berhasil diperbarui.`, 'success');
  };

  const handleResetDefaultRecipients = () => {
    persistSettingsOptimistic({
      ...settings,
      rules: DEFAULT_EMAIL_RULES.map((r) => ({
        ...r,
        recipients: [...r.recipients],
      })),
    });
    showToast('Daftar penerima dikembalikan ke pengaturan default.', 'success');
  };

  // Manual Send: ALWAYS allowed for single-row click even if rule.enabled is OFF!
  const handlePrepareSend = async (
    targetRules: EmailRecipientRule[],
    isSingleManual = false
  ) => {
    const validTargets = targetRules.filter((r) =>
      r.recipients.some((e) => e.trim().includes('@'))
    );
    if (validTargets.length === 0) {
      showToast('Aturan penerima tidak memiliki alamat email yang valid.', 'warning');
      return;
    }

    const activeTargets = isSingleManual
      ? validTargets
      : validTargets.filter((r) => r.enabled);

    const rulesForModal = isSingleManual
      ? validTargets
      : activeTargets.length > 0
      ? validTargets
      : validTargets;

    setIncludeInactiveInBulk(!isSingleManual && activeTargets.length === 0);
    setSkipZeroInModal(isSingleManual ? false : settings.skipIfZeroVariance);

    // Ensure discrepancy dataset is available (uses fast cache if not yet loaded)
    let currentDataset = dataset;
    if (!currentDataset) {
      currentDataset = await handleComputeDiscrepancies(true, false);
      if (!currentDataset) return;
    }

    setConfirmModal({
      type: 'send_emails',
      rules: rulesForModal,
      isSingleManual,
      title: isSingleManual
        ? `Kirim Manual — ${validTargets[0].label}`
        : `Kirim Laporan Selisih Cabang & Kategori`,
      description: isSingleManual
        ? `Email laporan selisih stok periode ${formatToDDMMYYYY(currentDataset.reportDateIso)} akan dikirim ke ${validTargets[0].recipients.join(', ')}.`
        : `Email laporan selisih stok periode ${formatToDDMMYYYY(currentDataset.reportDateIso)} akan dikirim via Gmail (${gmailUser?.email || 'silakan hubungkan Gmail'}).`,
    });
  };

  const rulesEffectiveInModal = useMemo(() => {
    if (!confirmModal) return [];
    if (confirmModal.isSingleManual || includeInactiveInBulk) {
      return confirmModal.rules;
    }
    return confirmModal.rules.filter((r) => r.enabled);
  }, [confirmModal, includeInactiveInBulk]);

  const handleConfirmSendEmails = async () => {
    if (!confirmModal) return;

    const rulesToSend = rulesEffectiveInModal;
    if (rulesToSend.length === 0) {
      showToast(
        'Tidak ada penerima aktif yang dipilih. Aktifkan minimal satu jadwal atau centang sertakan jadwal OFF.',
        'warning'
      );
      return;
    }

    let accessToken = await getGmailAccessToken();
    if (!accessToken) {
      // Prompt sign in right inside the send flow
      await handleGmailConnect();
      accessToken = await getGmailAccessToken();
      if (!accessToken) {
        return;
      }
    }

    let currentDataset = dataset;
    if (!currentDataset) {
      currentDataset = await handleComputeDiscrepancies(true, false);
      if (!currentDataset) return;
    }

    try {
      setIsDispatching(true);
      const st = getGmailAuthStatus();
      const result = await dispatchEmailRules({
        rules: rulesToSend,
        dataset: currentDataset,
        accessToken,
        fromEmail: st.user?.email || gmailUser?.email,
        skipIfZeroVariance: skipZeroInModal,
        triggerType: 'manual',
        sentBy: activeUsername,
        ignoreEnabledFlag: true,
        onProgress: (p) => setDispatchProgress(p),
      });

      // Immediately reflect local logs, then sync Firestore
      setDeliveryLogs(getLocalEmailDeliveryLogs(100));
      getEmailDeliveryLogs(100)
        .then((updated) => {
          if (mountedRef.current) setDeliveryLogs(updated);
        })
        .catch(() => {});

      if (!confirmModal.isSingleManual && result.sent > 0) {
        persistSettingsOptimistic({
          ...settings,
          lastAutoSentDate: currentDataset.reportDateIso,
          lastSentTimestamp: Date.now(),
        });
      }

      if (result.failed > 0) {
        showToast(
          `Selesai dengan kendala: ${result.sent} terkirim, ${result.skipped} dilewati, ${result.failed} gagal.`,
          'warning'
        );
      } else {
        showToast(
          `Berhasil! ${result.sent} email terkirim via Gmail${result.skipped > 0 ? ` (${result.skipped} dilewati karena 0 selisih)` : ''}.`,
          'success'
        );
      }
    } catch (err: any) {
      showToast(err?.message || 'Terjadi kesalahan saat mengirim email.', 'error');
    } finally {
      if (mountedRef.current) {
        setIsDispatching(false);
        setDispatchProgress(null);
        setConfirmModal(null);
      }
    }
  };

  // Filtered rules
  const filteredRules = useMemo(() => {
    const q = searchTerm.toLowerCase().trim();
    return settings.rules.filter((r) => {
      if (scopeFilter !== 'ALL' && r.scopeType !== scopeFilter) return false;
      if (!q) return true;
      return (
        r.label.toLowerCase().includes(q) ||
        r.targetScope.toLowerCase().includes(q) ||
        r.recipients.some((email) => email.toLowerCase().includes(q))
      );
    });
  }, [settings.rules, scopeFilter, searchTerm]);

  const ruleDiscrepancyMap = useMemo(() => {
    const map = new Map<string, { total: number; discrepancies: number }>();
    if (!dataset) return map;
    settings.rules.forEach((rule) => {
      const { scopedAll, discrepancies } = getItemsForRule(
        dataset.allItems,
        rule
      );
      map.set(rule.id, {
        total: scopedAll.length,
        discrepancies: discrepancies.length,
      });
    });
    return map;
  }, [settings.rules, dataset]);

  const kpiStats = useMemo(() => {
    const totalDiscrepancies = dataset?.discrepantItems.length ?? 0;
    const branchesAffected = new Set(
      (dataset?.discrepantItems || []).map((i) => i.area)
    ).size;
    const categoriesAffected = new Set(
      (dataset?.discrepantItems || []).map((i) => i.categoryLabel)
    ).size;
    const activeRuleCount = settings.rules.filter((r) => r.enabled).length;
    return {
      totalDiscrepancies,
      branchesAffected,
      categoriesAffected,
      activeRuleCount,
    };
  }, [dataset, settings.rules]);

  // Preview modal computed HTML
  const previewContent = useMemo(() => {
    if (!previewRule || !dataset) return null;
    const { scopedAll, discrepancies } = getItemsForRule(
      dataset.allItems,
      previewRule
    );
    return {
      subject: buildDiscrepancyEmailSubject(
        previewRule,
        discrepancies.length,
        dataset.reportDateIso
      ),
      html: buildDiscrepancyEmailHtml(
        previewRule,
        scopedAll,
        discrepancies,
        dataset.reportDateIso
      ),
      discrepanciesCount: discrepancies.length,
    };
  }, [previewRule, dataset]);

  return (
    <div className="space-y-5 animate-fade-in-up">
      {/* Top Header Banner + Gmail Auth Card */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        {/* Schedule & Status Banner (2 cols) */}
        <div className="xl:col-span-2 bg-gradient-to-br from-slate-900 via-indigo-950 to-slate-900 rounded-2xl p-5 sm:p-6 text-white shadow-lg border border-indigo-500/20 relative overflow-hidden">
          <div className="absolute -right-12 -top-12 w-48 h-48 rounded-full bg-indigo-500/15 blur-2xl pointer-events-none" />
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 relative z-10">
            <div>
              <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full bg-indigo-500/20 border border-indigo-400/30 text-indigo-200 text-[11px] font-bold tracking-wider uppercase mb-3">
                <CalendarClock className="w-3.5 h-3.5 text-cyan-300" />
                <span>Otomatisasi & Kirim Manual Laporan Selisih (Super Admin)</span>
              </div>
              <h2 className="text-xl sm:text-2xl font-extrabold tracking-tight text-white">
                Pengiriman Email Selisih Cabang & Kategori
              </h2>
              <p className="text-xs sm:text-sm text-slate-300 mt-1.5 max-w-2xl leading-relaxed">
                Kirim laporan selisih stok real-time ke PIC 11 cabang & PIC kategori nasional secara otomatis setiap pukul{' '}
                <strong className="text-cyan-300">{settings.sendTime || '10:00'} WIB</strong> atau kirim manual kapan saja per cabang maupun sekaligus.
              </p>
            </div>

            <JakartaClockPanel
              sendTime={settings.sendTime || '10:00'}
              enabled={settings.enabled}
              lastAutoSentDate={settings.lastAutoSentDate}
            />
          </div>

          {/* Schedule Controls Footer */}
          <div className="mt-5 pt-4 border-t border-white/10 flex flex-wrap items-center justify-between gap-3 relative z-10">
            <div className="flex flex-wrap items-center gap-3">
              {/* Clickable ON / OFF Global Schedule Switch */}
              <button
                type="button"
                role="switch"
                aria-checked={settings.enabled}
                onClick={handleToggleGlobalSchedule}
                className={`inline-flex items-center gap-2.5 px-3.5 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer select-none border ${
                  settings.enabled
                    ? 'bg-emerald-500/90 hover:bg-emerald-500 text-white border-emerald-400 shadow-md shadow-emerald-500/25'
                    : 'bg-slate-800/80 hover:bg-slate-700 text-slate-200 border-white/15'
                }`}
                title="Klik untuk mengaktifkan (ON) atau menonaktifkan (OFF) jadwal otomatis harian"
              >
                <Power className="w-3.5 h-3.5" />
                <span>Jadwal Aktif:</span>
                <span
                  className={`px-2 py-0.5 rounded-md text-[10px] font-black tracking-wider ${
                    settings.enabled
                      ? 'bg-white text-emerald-700'
                      : 'bg-slate-600 text-slate-200'
                  }`}
                >
                  {settings.enabled ? 'ON' : 'OFF'}
                </span>
              </button>

              <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-white/10 border border-white/15 text-xs">
                <span className="text-slate-300 font-semibold">Jam Kirim:</span>
                <input
                  type="time"
                  value={settings.sendTime || '10:00'}
                  onChange={(e) =>
                    persistSettingsOptimistic({
                      ...settings,
                      sendTime: e.target.value,
                    })
                  }
                  className="bg-transparent text-white font-mono font-bold outline-none cursor-pointer"
                />
                <span className="text-[10px] text-indigo-300 font-bold">WIB</span>
              </label>

              <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-white/10 border border-white/15 text-xs cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={Boolean(settings.skipIfZeroVariance)}
                  onChange={(e) =>
                    persistSettingsOptimistic({
                      ...settings,
                      skipIfZeroVariance: e.target.checked,
                    })
                  }
                  className="rounded accent-cyan-400 cursor-pointer"
                />
                <span className="text-slate-200 font-medium">
                  Lewati 0 selisih (jadwal auto)
                </span>
              </label>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => handleComputeDiscrepancies(false, true)}
                disabled={isComputingData}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/20 border border-white/15 text-xs font-bold text-white transition-all cursor-pointer disabled:opacity-60"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${isComputingData ? 'animate-spin' : ''}`}
                />
                <span>
                  {isComputingData ? 'Menghitung...' : 'Tarik Selisih Terbaru'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => handlePrepareSend(settings.rules, false)}
                disabled={isDispatching || isComputingData}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 text-xs font-bold text-white shadow-lg shadow-cyan-500/25 transition-all cursor-pointer disabled:opacity-50"
              >
                <Send className="w-3.5 h-3.5" />
                <span>Kirim Semua Manual</span>
              </button>
            </div>
          </div>
        </div>

        {/* Gmail Connection Card (1 col) */}
        <div className="bg-white rounded-2xl p-5 border border-slate-200 shadow-xs flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-2">
                <div className="w-9 h-9 rounded-xl bg-rose-50 border border-rose-200 flex items-center justify-center text-rose-600">
                  <Mail className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-extrabold text-slate-900">
                    Koneksi Akun Gmail
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Pengirim resmi laporan harian
                  </p>
                </div>
              </div>
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider ${
                  hasGmailToken
                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                    : 'bg-amber-50 text-amber-700 border border-amber-200'
                }`}
              >
                {hasGmailToken ? 'Terhubung' : 'Perlu Login'}
              </span>
            </div>

            {hasGmailToken && gmailUser ? (
              <div className="p-3 rounded-xl bg-emerald-50/70 border border-emerald-200 space-y-2">
                <div className="flex items-center gap-2.5">
                  {gmailUser.photoURL ? (
                    <img
                      src={gmailUser.photoURL}
                      alt={gmailUser.displayName || 'Gmail User'}
                      className="w-8 h-8 rounded-full border border-emerald-300"
                    />
                  ) : (
                    <div className="w-8 h-8 rounded-full bg-emerald-600 text-white flex items-center justify-center text-xs font-bold">
                      {(gmailUser.email || 'G')[0].toUpperCase()}
                    </div>
                  )}
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-slate-900 truncate">
                      {gmailUser.displayName || 'Akun Google'}
                    </div>
                    <div className="text-[11px] font-mono text-emerald-800 truncate">
                      {gmailUser.email}
                    </div>
                  </div>
                </div>
                <div className="flex items-center justify-between text-[11px] text-emerald-700 pt-1 border-t border-emerald-200/80">
                  <span className="flex items-center gap-1 font-medium">
                    <ShieldCheck className="w-3.5 h-3.5" />
                    Sesi kirim aktif (~{tokenExpiryMins} mnt)
                  </span>
                  <button
                    type="button"
                    onClick={handleGmailDisconnect}
                    className="inline-flex items-center gap-1 text-rose-600 hover:text-rose-700 font-bold cursor-pointer"
                  >
                    <LogOut className="w-3 h-3" /> Putuskan
                  </button>
                </div>
              </div>
            ) : (
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                <p className="text-xs text-slate-600 leading-relaxed">
                  Hubungkan akun Gmail Anda agar Dashboard WH dapat mengirim laporan selisih secara manual maupun otomatis pukul {settings.sendTime || '10:00'} WIB.
                </p>
                <GoogleSignInButton
                  onClick={handleGmailConnect}
                  disabled={isSigningInGmail}
                  label={
                    isSigningInGmail
                      ? 'Menghubungkan...'
                      : 'Sign in with Google'
                  }
                />
              </div>
            )}
          </div>

          <div className="mt-3 pt-2.5 border-t border-slate-100 text-[11px] text-slate-500 leading-snug">
            <strong>Info:</strong> Anda tetap dapat menekan tombol <strong>Kirim</strong> manual pada masing-masing baris meskipun status jadwal baris tersebut OFF.
          </div>
        </div>
      </div>

      {/* KPI Metrics Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs">
          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
            Total SKU Selisih (All Cabang)
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="text-2xl font-black text-rose-600">
              {isComputingData && !dataset ? '...' : kpiStats.totalDiscrepancies}
            </span>
            <span className="text-xs font-semibold text-slate-400">
              / {dataset?.allItems.length ?? 0} SKU
            </span>
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs">
          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
            Cabang Ada Selisih
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="text-2xl font-black text-slate-900">
              {isComputingData && !dataset ? '...' : kpiStats.branchesAffected}
            </span>
            <span className="text-xs font-semibold text-slate-400">
              dari 11 cabang
            </span>
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs">
          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
            Kategori Terdampak
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="text-2xl font-black text-indigo-600">
              {isComputingData && !dataset ? '...' : kpiStats.categoriesAffected}
            </span>
            <span className="text-xs font-semibold text-slate-400">
              kategori aktif
            </span>
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs">
          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
            Jadwal Penerima ON
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="text-2xl font-black text-emerald-600">
              {kpiStats.activeRuleCount}
            </span>
            <span className="text-xs font-semibold text-slate-400">
              / {settings.rules.length} aturan
            </span>
          </div>
        </div>
      </div>

      {/* Sub-navigation Tabs (Rules vs Logs) */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 flex flex-col md:flex-row md:items-center justify-between gap-3 bg-slate-50/70">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setActiveView('rules')}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                activeView === 'rules'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'
              }`}
            >
              <Mail className="w-3.5 h-3.5" />
              <span>Daftar Penerima ({settings.rules.length})</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveView('logs')}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                activeView === 'logs'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'
              }`}
            >
              <History className="w-3.5 h-3.5" />
              <span>Riwayat Pengiriman ({deliveryLogs.length})</span>
            </button>
          </div>

          {activeView === 'rules' ? (
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Cari cabang atau email PIC..."
                  className="pl-8 pr-3 py-1.5 text-xs bg-white border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 w-52 sm:w-60"
                />
              </div>

              <div className="inline-flex items-center rounded-xl border border-slate-200 bg-white p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setScopeFilter('ALL')}
                  className={`px-2.5 py-1 rounded-lg font-bold cursor-pointer ${
                    scopeFilter === 'ALL'
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Semua
                </button>
                <button
                  type="button"
                  onClick={() => setScopeFilter('branch')}
                  className={`px-2.5 py-1 rounded-lg font-bold cursor-pointer ${
                    scopeFilter === 'branch'
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Cabang (11)
                </button>
                <button
                  type="button"
                  onClick={() => setScopeFilter('category')}
                  className={`px-2.5 py-1 rounded-lg font-bold cursor-pointer ${
                    scopeFilter === 'category'
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Kategori (3)
                </button>
              </div>

              <button
                type="button"
                onClick={handleResetDefaultRecipients}
                title="Kembalikan daftar email ke default"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-100 text-xs font-semibold cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Reset Default</span>
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={refreshAllMetadata}
              disabled={loadingLogs}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${loadingLogs ? 'animate-spin' : ''}`}
              />
              <span>Muat Ulang Log</span>
            </button>
          )}
        </div>

        {/* View 1: Recipient Matrix Table */}
        {activeView === 'rules' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[860px]">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  <th className="px-4 py-3">Tipe</th>
                  <th className="px-4 py-3">Target Cabang / Kategori</th>
                  <th className="px-4 py-3">Email Penerima (Gmail)</th>
                  <th className="px-4 py-3 text-center">Status Selisih Live</th>
                  <th className="px-4 py-3 text-center">Jadwal Aktif (ON/OFF)</th>
                  <th className="px-4 py-3 text-right">Aksi Manual</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {filteredRules.map((rule) => {
                  const counts = ruleDiscrepancyMap.get(rule.id);
                  const hasDiscrepancy = (counts?.discrepancies ?? 0) > 0;
                  const hasValidEmail = rule.recipients.some((e) =>
                    e.trim().includes('@')
                  );

                  return (
                    <tr
                      key={rule.id}
                      className={`hover:bg-slate-50/90 transition-colors ${
                        !rule.enabled ? 'bg-slate-50/50' : ''
                      }`}
                    >
                      <td className="px-4 py-3">
                        {rule.scopeType === 'branch' ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-blue-50 text-blue-700 border border-blue-200 text-[10px] font-bold uppercase">
                            <Building2 className="w-3 h-3" /> Cabang
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-violet-50 text-violet-700 border border-violet-200 text-[10px] font-bold uppercase">
                            <Layers className="w-3 h-3" /> All Cabang
                          </span>
                        )}
                      </td>

                      <td className="px-4 py-3">
                        <div className="font-bold text-slate-900">
                          {rule.label}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {rule.scopeDisplayName}
                        </div>
                      </td>

                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {rule.recipients.map((email) => (
                            <span
                              key={email}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-100 text-slate-800 border border-slate-200 font-mono text-[11px]"
                            >
                              {email}
                            </span>
                          ))}
                          <button
                            type="button"
                            onClick={() => {
                              setEditingRule(rule);
                              setEditEmailsText(rule.recipients.join(', '));
                            }}
                            title="Edit alamat email penerima"
                            className="p-1 rounded-md text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>

                      <td className="px-4 py-3 text-center">
                        {isComputingData && !counts ? (
                          <span className="inline-flex items-center gap-1 text-slate-400">
                            <Loader2 className="w-3 h-3 animate-spin" /> Menghitung...
                          </span>
                        ) : counts ? (
                          hasDiscrepancy ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-rose-50 text-rose-700 border border-rose-200 font-bold text-[11px]">
                              <AlertTriangle className="w-3 h-3" />
                              {counts.discrepancies} SKU Selisih
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-bold text-[11px]">
                              <CheckCircle2 className="w-3 h-3" />
                              Match (0 Selisih)
                            </span>
                          )
                        ) : (
                          <span className="text-slate-400 italic">Belum ditarik</span>
                        )}
                      </td>

                      {/* Explicit Clickable ON / OFF Switch */}
                      <td className="px-4 py-3 text-center">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={rule.enabled}
                          onClick={() => handleToggleRuleEnabled(rule.id)}
                          className={`inline-flex items-center gap-1.5 pl-1 pr-2.5 py-1 rounded-full text-[11px] font-extrabold transition-all cursor-pointer select-none border ${
                            rule.enabled
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-300 hover:bg-emerald-100'
                              : 'bg-slate-100 text-slate-500 border-slate-300 hover:bg-slate-200'
                          }`}
                          title={
                            rule.enabled
                              ? 'Klik untuk ubah jadwal otomatis penerima ini ke OFF'
                              : 'Klik untuk ubah jadwal otomatis penerima ini ke ON'
                          }
                        >
                          <span
                            className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors ${
                              rule.enabled ? 'bg-emerald-500' : 'bg-slate-400'
                            }`}
                          >
                            <span
                              className={`inline-block h-3 w-3 transform rounded-full bg-white shadow-xs transition-transform ${
                                rule.enabled ? 'translate-x-3.5' : 'translate-x-0.5'
                              }`}
                            />
                          </span>
                          <span>{rule.enabled ? 'ON' : 'OFF'}</span>
                        </button>
                      </td>

                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setPreviewRule(rule)}
                            disabled={!dataset}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 font-semibold text-[11px] cursor-pointer disabled:opacity-50"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>Preview</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => handlePrepareSend([rule], true)}
                            disabled={!hasValidEmail || isDispatching}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-semibold text-[11px] cursor-pointer disabled:opacity-50"
                            title="Kirim email laporan cabang/kategori ini secara manual sekarang"
                          >
                            <Send className="w-3 h-3" />
                            <span>Kirim</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* View 2: Delivery Audit Logs */}
        {activeView === 'logs' && (
          <div className="overflow-x-auto">
            {deliveryLogs.length === 0 ? (
              <div className="p-12 text-center text-slate-500">
                <Mail className="w-10 h-10 text-slate-300 mx-auto mb-2" />
                <p className="text-sm font-semibold text-slate-600">
                  Belum ada riwayat pengiriman email
                </p>
                <p className="text-xs text-slate-400 mt-1">
                  Pengiriman otomatis pukul 10:00 WIB dan kirim manual akan tercatat di sini.
                </p>
              </div>
            ) : (
              <table className="w-full text-left border-collapse min-w-[820px]">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    <th className="px-4 py-3">Waktu Kirim</th>
                    <th className="px-4 py-3">Pemicu</th>
                    <th className="px-4 py-3">Target Cabang / Kategori</th>
                    <th className="px-4 py-3">Penerima</th>
                    <th className="px-4 py-3 text-center">SKU Selisih</th>
                    <th className="px-4 py-3 text-center">Status</th>
                    <th className="px-4 py-3">Keterangan</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {deliveryLogs.map((log) => (
                    <tr key={log.id} className="hover:bg-slate-50/80">
                      <td className="px-4 py-3 font-mono text-[11px] text-slate-700">
                        {new Date(log.timestamp).toLocaleString('id-ID', {
                          timeZone: 'Asia/Jakarta',
                        })}{' '}
                        WIB
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                            log.triggerType === 'auto_10am'
                              ? 'bg-cyan-50 text-cyan-700 border border-cyan-200'
                              : 'bg-slate-100 text-slate-700 border border-slate-200'
                          }`}
                        >
                          {log.triggerType === 'auto_10am'
                            ? 'Otomatis 10:00'
                            : 'Manual'}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-bold text-slate-900">
                        {log.ruleLabel}
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] text-slate-600">
                        {(log.recipients || []).join(', ')}
                      </td>
                      <td className="px-4 py-3 text-center font-bold">
                        {log.discrepancyCount}
                      </td>
                      <td className="px-4 py-3 text-center">
                        {log.status === 'sent' && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-bold text-[11px]">
                            <Check className="w-3 h-3" /> Terkirim
                          </span>
                        )}
                        {log.status === 'skipped' && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 border border-slate-200 font-bold text-[11px]">
                            Dilewati (0 Selisih)
                          </span>
                        )}
                        {log.status === 'error' && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-50 text-rose-700 border border-rose-200 font-bold text-[11px]">
                            <X className="w-3 h-3" /> Gagal
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-[11px] text-slate-500">
                        {log.errorMessage
                          ? log.errorMessage
                          : log.messageId
                          ? `Gmail ID: ${log.messageId}`
                          : `Periode ${formatToDDMMYYYY(log.dateStr)}`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
      </div>

      {/* MANDATORY Confirmation Modal before Sending Emails via Gmail */}
      {confirmModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full border border-slate-200 shadow-2xl overflow-hidden animate-fade-in-up">
            <div className="px-5 py-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-xl bg-indigo-100 text-indigo-600 flex items-center justify-center">
                  <Send className="w-4 h-4" />
                </div>
                <h3 className="text-sm font-extrabold text-slate-900">
                  {confirmModal.title}
                </h3>
              </div>
              <button
                type="button"
                disabled={isDispatching}
                onClick={() => setConfirmModal(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3 text-xs text-slate-600">
              <p className="leading-relaxed">{confirmModal.description}</p>

              {/* Inline Gmail Sign-In Step if not yet connected */}
              {!hasGmailToken && (
                <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 space-y-2.5">
                  <div className="text-xs font-bold text-amber-900">
                    Akun Gmail belum terhubung
                  </div>
                  <p className="text-[11px] text-amber-800">
                    Hubungkan akun Gmail Anda terlebih dahulu untuk mengirimkan laporan melalui Gmail API.
                  </p>
                  <GoogleSignInButton
                    onClick={handleGmailConnect}
                    disabled={isSigningInGmail}
                    label={
                      isSigningInGmail
                        ? 'Menghubungkan...'
                        : 'Sign in with Google'
                    }
                  />
                </div>
              )}

              {/* Bulk Options */}
              {!confirmModal.isSingleManual && (
                <div className="flex flex-col gap-2 p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={includeInactiveInBulk}
                      onChange={(e) => setIncludeInactiveInBulk(e.target.checked)}
                      className="rounded accent-indigo-600 cursor-pointer"
                    />
                    <span className="font-semibold text-slate-700">
                      Kirim juga ke penerima yang jadwalnya sedang OFF ({confirmModal.rules.length} total penerima)
                    </span>
                  </label>

                  <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={skipZeroInModal}
                      onChange={(e) => setSkipZeroInModal(e.target.checked)}
                      className="rounded accent-indigo-600 cursor-pointer"
                    />
                    <span className="font-semibold text-slate-700">
                      Lewati penerima dengan 0 selisih (Match 100%)
                    </span>
                  </label>
                </div>
              )}

              <div className="max-h-52 overflow-y-auto border border-slate-200 rounded-xl divide-y divide-slate-100 bg-slate-50/70">
                {rulesEffectiveInModal.length === 0 ? (
                  <div className="p-4 text-center text-slate-500">
                    Semua aturan jadwal saat ini OFF. Centang opsi di atas untuk mengirim secara manual ke seluruh penerima.
                  </div>
                ) : (
                  rulesEffectiveInModal.map((r) => {
                    const cnt = ruleDiscrepancyMap.get(r.id)?.discrepancies ?? 0;
                    const willSkip = skipZeroInModal && cnt === 0;
                    return (
                      <div
                        key={r.id}
                        className="px-3 py-2 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 font-bold text-slate-800">
                            <span>{r.label}</span>
                            {!r.enabled && (
                              <span className="px-1.5 py-0.2 rounded bg-slate-200 text-slate-600 text-[9px] font-bold">
                                JADWAL OFF
                              </span>
                            )}
                          </div>
                          <div className="font-mono text-[11px] text-slate-500 truncate">
                            {r.recipients.join(', ')}
                          </div>
                        </div>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${
                            willSkip
                              ? 'bg-slate-200 text-slate-600'
                              : cnt > 0
                              ? 'bg-rose-100 text-rose-700'
                              : 'bg-emerald-100 text-emerald-700'
                          }`}
                        >
                          {willSkip
                            ? 'Dilewati (0 selisih)'
                            : `${cnt} SKU selisih`}
                        </span>
                      </div>
                    );
                  })
                )}
              </div>

              {isDispatching && dispatchProgress && (
                <div className="p-3 rounded-xl bg-indigo-50 border border-indigo-200 space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] font-bold text-indigo-900">
                    <span>
                      Mengirim ({dispatchProgress.current}/{dispatchProgress.total}):{' '}
                      {dispatchProgress.currentRuleLabel}
                    </span>
                    <span>
                      {Math.round(
                        (dispatchProgress.current / dispatchProgress.total) *
                          100
                      )}
                      %
                    </span>
                  </div>
                  <div className="w-full h-2 bg-indigo-200 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-indigo-600 transition-all duration-300"
                      style={{
                        width: `${
                          (dispatchProgress.current /
                            dispatchProgress.total) *
                          100
                        }%`,
                      }}
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2.5">
              <button
                type="button"
                disabled={isDispatching}
                onClick={() => setConfirmModal(null)}
                className="px-4 py-2 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-700 hover:bg-slate-100 cursor-pointer disabled:opacity-50"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={isDispatching || rulesEffectiveInModal.length === 0 || !hasGmailToken}
                onClick={handleConfirmSendEmails}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-xs font-bold text-white shadow-xs cursor-pointer disabled:opacity-50"
              >
                {isDispatching ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Mengirim via Gmail...</span>
                  </>
                ) : (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    <span>
                      Konfirmasi & Kirim ({rulesEffectiveInModal.length} Email)
                    </span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Recipient Modal */}
      {editingRule && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full border border-slate-200 shadow-2xl overflow-hidden animate-fade-in-up">
            <div className="px-5 py-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-extrabold text-slate-900">
                Ubah Email Penerima — {editingRule.label}
              </h3>
              <button
                type="button"
                onClick={() => setEditingRule(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              <p className="text-xs text-slate-500">
                Masukkan satu atau lebih alamat email penerima dipisahkan dengan tanda koma (<code className="bg-slate-100 px-1 rounded">,</code>).
              </p>
              <textarea
                rows={3}
                value={editEmailsText}
                onChange={(e) => setEditEmailsText(e.target.value)}
                placeholder="email1@penguin.co.id, email2@penguin.co.id"
                className="w-full p-3 text-xs font-mono border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/25 focus:border-indigo-500"
              />
            </div>
            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingRule(null)}
                className="px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={handleSaveEditedRule}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-xs font-bold text-white cursor-pointer"
              >
                Simpan Perubahan
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Preview Email HTML Modal */}
      {previewRule && previewContent && (
        <div className="fixed inset-0 z-50 bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-4xl w-full max-h-[90vh] flex flex-col border border-slate-200 shadow-2xl overflow-hidden animate-fade-in-up">
            <div className="px-5 py-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="text-[11px] font-bold uppercase text-indigo-600">
                  Preview Email — {previewRule.label}
                </div>
                <h3 className="text-sm font-extrabold text-slate-900 truncate">
                  {previewContent.subject}
                </h3>
                <div className="text-[11px] font-mono text-slate-500 truncate mt-0.5">
                  Kepada: {previewRule.recipients.join(', ')}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPreviewRule(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto bg-slate-100 p-3">
              <iframe
                title="Email HTML Preview"
                srcDoc={previewContent.html}
                className="w-full h-[65vh] bg-white rounded-xl border border-slate-200"
              />
            </div>

            <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex items-center justify-between">
              <span className="text-xs text-slate-500">
                Total item selisih pada email ini:{' '}
                <strong className="text-slate-900">
                  {previewContent.discrepanciesCount} SKU
                </strong>
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPreviewRule(null)}
                  className="px-3.5 py-1.5 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-700 cursor-pointer"
                >
                  Tutup
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const r = previewRule;
                    setPreviewRule(null);
                    handlePrepareSend([r], true);
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-xs font-bold text-white cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Kirim Email Ini</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});

export default EmailAutomationConsole;
