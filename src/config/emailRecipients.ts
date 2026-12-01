export type EmailScopeType = 'branch' | 'category';

export type CategorySourceCode = 'INPUT' | 'INPUT RM' | 'INPUT MFG' | 'INPUT SUPPLIES';

export interface EmailRecipientRule {
  id: string;
  label: string;
  scopeType: EmailScopeType;
  /** Branch name (e.g. 'Jakarta') or Category source code (e.g. 'INPUT RM', 'INPUT MFG', 'INPUT') */
  targetScope: string;
  scopeDisplayName: string;
  recipients: string[];
  enabled: boolean;
}

export interface EmailAutomationSettings {
  enabled: boolean;
  sendTime: string; // "10:00"
  timezone: string; // "Asia/Jakarta"
  skipIfZeroVariance: boolean;
  lastAutoSentDate: string; // YYYY-MM-DD in Asia/Jakarta
  lastSentTimestamp?: number;
  rules: EmailRecipientRule[];
  updatedAt: number;
  updatedBy?: string;
}

export interface EmailDeliveryLog {
  id: string;
  timestamp: number;
  dateStr: string; // YYYY-MM-DD
  ruleId: string;
  ruleLabel: string;
  scopeType: EmailScopeType;
  targetScope: string;
  recipients: string[];
  discrepancyCount: number;
  status: 'sent' | 'skipped' | 'error';
  messageId?: string;
  errorMessage?: string;
  sentBy?: string;
  triggerType: 'auto_10am' | 'manual';
}

export const DEFAULT_EMAIL_RULES: EmailRecipientRule[] = [
  // 11 Cabang (Seluruh kategori per cabang)
  {
    id: 'branch_jakarta',
    label: 'Cabang Jakarta',
    scopeType: 'branch',
    targetScope: 'Jakarta',
    scopeDisplayName: 'Jakarta (Semua Kategori)',
    recipients: ['heri.suprapto@penguin.co.id'],
    enabled: true,
  },
  {
    id: 'branch_karawang',
    label: 'Cabang Karawang',
    scopeType: 'branch',
    targetScope: 'Karawang',
    scopeDisplayName: 'Karawang (Semua Kategori)',
    recipients: ['hendra.gunawan@penguin.co.id', 'aldi.alfianto@penguin.co.id'],
    enabled: true,
  },
  {
    id: 'branch_semarang',
    label: 'Cabang Semarang',
    scopeType: 'branch',
    targetScope: 'Semarang',
    scopeDisplayName: 'Semarang (Semua Kategori)',
    recipients: ['jevita.fitriana@penguin.co.id'],
    enabled: true,
  },
  {
    id: 'branch_medan',
    label: 'Cabang Medan',
    scopeType: 'branch',
    targetScope: 'Medan',
    scopeDisplayName: 'Medan (Semua Kategori)',
    recipients: ['alex.hermawan@penguin.co.id'],
    enabled: true,
  },
  {
    id: 'branch_palembang',
    label: 'Cabang Palembang',
    scopeType: 'branch',
    targetScope: 'Palembang',
    scopeDisplayName: 'Palembang (Semua Kategori)',
    recipients: ['filza.putra@penguin.co.id'],
    enabled: true,
  },
  {
    id: 'branch_pekanbaru',
    label: 'Cabang Pekanbaru',
    scopeType: 'branch',
    targetScope: 'Pekanbaru',
    scopeDisplayName: 'Pekanbaru (Semua Kategori)',
    recipients: ['muhammad.ikhsan@penguin.co.id'],
    enabled: true,
  },
  {
    id: 'branch_makassar',
    label: 'Cabang Makassar',
    scopeType: 'branch',
    targetScope: 'Makassar',
    scopeDisplayName: 'Makassar (Semua Kategori)',
    recipients: ['hariyo.widodo@penguin.co.id'],
    enabled: true,
  },
  {
    id: 'branch_pontianak',
    label: 'Cabang Pontianak',
    scopeType: 'branch',
    targetScope: 'Pontianak',
    scopeDisplayName: 'Pontianak (Semua Kategori)',
    recipients: ['aldo.syahputra@penguin.co.id'],
    enabled: true,
  },
  {
    id: 'branch_banjarmasin',
    label: 'Cabang Banjarmasin',
    scopeType: 'branch',
    targetScope: 'Banjarmasin',
    scopeDisplayName: 'Banjarmasin (Semua Kategori)',
    recipients: ['deny.anugrah@penguin.co.id'],
    enabled: true,
  },
  {
    id: 'branch_surabaya',
    label: 'Cabang Surabaya',
    scopeType: 'branch',
    targetScope: 'Surabaya',
    scopeDisplayName: 'Surabaya (Semua Kategori)',
    recipients: ['defi.wulansari@penguin.co.id'],
    enabled: true,
  },
  {
    id: 'branch_jember',
    label: 'Cabang Jember',
    scopeType: 'branch',
    targetScope: 'Jember',
    scopeDisplayName: 'Jember (Semua Kategori)',
    recipients: ['aang.sundawa@penguin.co.id'],
    enabled: true,
  },

  // 3 Kategori Nasional (All Cabang)
  {
    id: 'cat_all_rm',
    label: 'All Cabang — Raw Material',
    scopeType: 'category',
    targetScope: 'INPUT RM',
    scopeDisplayName: 'All Cabang (Raw Material)',
    recipients: ['desi.sari@penguin.id'],
    enabled: true,
  },
  {
    id: 'cat_all_mfg',
    label: 'All Cabang — Manufacturing',
    scopeType: 'category',
    targetScope: 'INPUT MFG',
    scopeDisplayName: 'All Cabang (Manufacturing)',
    recipients: ['ravindo.simarmata@penguin.id'],
    enabled: true,
  },
  {
    id: 'cat_all_acc',
    label: 'All Cabang — Accessories',
    scopeType: 'category',
    targetScope: 'INPUT',
    scopeDisplayName: 'All Cabang (Accessories)',
    recipients: ['muhammad.prasetyo@penguin.id'],
    enabled: true,
  },
];

export const DEFAULT_EMAIL_AUTOMATION_SETTINGS: EmailAutomationSettings = {
  enabled: true,
  sendTime: '10:00',
  timezone: 'Asia/Jakarta',
  skipIfZeroVariance: true,
  lastAutoSentDate: '',
  rules: DEFAULT_EMAIL_RULES,
  updatedAt: Date.now(),
  updatedBy: 'system',
};
