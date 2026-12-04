import { getAppRouterConfig } from '@/lib/routerMode';
import type { PersonnelDirectoryItem } from '@/types/domain.types';

export const PERSONNEL_PRINT_JOB_PREFIX = 'portal_personnel_print_job_';
export const PERSONNEL_PRINT_JOB_TTL_MS = 60_000;

/**
 * Slim personnel row for ephemeral print-job storage (~13 fields only)
 * so sessionStorage/localStorage stays lightweight even for 2,000+ rows.
 */
export interface PersonnelRosterPrintRow {
  id: string;
  cid: string;
  position_number: string | null;
  full_name: string;
  position_text: string;
  current_salary: number | null;
  bureau_name: string | null;
  office_id: string | null;
  office_name: string | null;
  department_id: string | null;
  department_name: string | null;
  division_id: string | null;
  division_name: string | null;
}

export interface PersonnelRosterPrintPayload {
  rows: PersonnelRosterPrintRow[];
  filterSummary?: string;
  organizationName?: string;
  bureauName?: string;
  createdAt: number;
}

interface StoredPrintJobEnvelope {
  createdAt: number;
  expiresAt: number;
  payload: PersonnelRosterPrintPayload;
}

// In-memory cache so React 18 StrictMode double-mounts still receive the consumed payload
const consumedJobCache = new Map<string, PersonnelRosterPrintPayload>();

function generateJobId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Converts full PersonnelDirectoryItem rows into slim PersonnelRosterPrintRow records.
 */
export function toSlimPersonnelPrintRows(
  rows: readonly PersonnelDirectoryItem[],
  formatPosition: (row: PersonnelDirectoryItem) => string
): PersonnelRosterPrintRow[] {
  return rows.map((row) => ({
    id: row.id,
    cid: row.cid,
    position_number: row.position_number ?? null,
    full_name: row.full_name,
    position_text: formatPosition(row) || '-',
    current_salary: row.current_salary ?? null,
    bureau_name: row.bureau_name ?? null,
    office_id: row.office_id ?? null,
    office_name: row.office_name ?? null,
    department_id: row.department_id ?? null,
    department_name: row.department_name ?? null,
    division_id: row.division_id ?? null,
    division_name: row.division_name ?? null,
  }));
}

/**
 * Builds the dedicated print URL for /admin/personnel/print supporting BOTH
 * BrowserRouter (Cloudflare Pages) and HashRouter (GitHub Pages `/Portal_SSO/`).
 */
export function buildPersonnelPrintUrl(jobId?: string): string {
  const { mode, basename } = getAppRouterConfig();
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const normalizedBase = basename === '/' ? '' : basename.replace(/\/+$/, '');
  const query = jobId ? `?job=${encodeURIComponent(jobId)}` : '';

  if (mode === 'hash') {
    let basePrefix: string;
    if (normalizedBase) {
      basePrefix = `${normalizedBase}/`;
    } else if (typeof window !== 'undefined' && window.location.pathname) {
      basePrefix = window.location.pathname;
    } else {
      basePrefix = '/';
    }
    return `${origin}${basePrefix}#/admin/personnel/print${query}`;
  }
  return `${origin}${normalizedBase}/admin/personnel/print${query}`;
}

function purgeExpiredFromStorage(storage: Storage, now: number): void {
  try {
    const keysToDelete: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (!key || !key.startsWith(PERSONNEL_PRINT_JOB_PREFIX)) continue;
      const raw = storage.getItem(key);
      if (!raw) {
        keysToDelete.push(key);
        continue;
      }
      try {
        const parsed = JSON.parse(raw) as Partial<StoredPrintJobEnvelope>;
        if (typeof parsed.expiresAt !== 'number' || parsed.expiresAt < now) {
          keysToDelete.push(key);
        }
      } catch {
        keysToDelete.push(key);
      }
    }
    for (const key of keysToDelete) {
      storage.removeItem(key);
    }
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

/**
 * Removes expired (> 60s) ephemeral personnel print jobs from sessionStorage and localStorage.
 */
export function cleanupExpiredPersonnelPrintJobs(now = Date.now()): void {
  if (typeof window === 'undefined') return;
  purgeExpiredFromStorage(window.sessionStorage, now);
  purgeExpiredFromStorage(window.localStorage, now);
}

/**
 * Stores the print payload in sessionStorage + localStorage (60s TTL) and opens
 * `/admin/personnel/print?job=<uuid>` in a new tab WITHOUT `noopener` so
 * same-origin sessionStorage clones cleanly and `window.close()` works.
 */
export function openPersonnelPrintTab(
  payload: Omit<PersonnelRosterPrintPayload, 'createdAt'>
): void {
  if (typeof window === 'undefined') return;

  const now = Date.now();
  cleanupExpiredPersonnelPrintJobs(now);

  const jobId = generateJobId();
  const storageKey = `${PERSONNEL_PRINT_JOB_PREFIX}${jobId}`;
  const fullPayload: PersonnelRosterPrintPayload = {
    ...payload,
    createdAt: now,
  };
  const envelope: StoredPrintJobEnvelope = {
    createdAt: now,
    expiresAt: now + PERSONNEL_PRINT_JOB_TTL_MS,
    payload: fullPayload,
  };
  const serialized = JSON.stringify(envelope);

  try {
    window.sessionStorage.setItem(storageKey, serialized);
  } catch {
    // Ignore sessionStorage errors
  }
  try {
    window.localStorage.setItem(storageKey, serialized);
  } catch {
    // Ignore localStorage quota errors
  }

  const url = buildPersonnelPrintUrl(jobId);
  window.open(url, '_blank');
}

/**
 * Consumes an ephemeral personnel print job by jobId.
 * StrictMode-safe via in-memory cache; falls back from sessionStorage to localStorage.
 */
export function consumePersonnelPrintJob(
  jobId: string | null | undefined
): PersonnelRosterPrintPayload | null {
  if (!jobId) return null;
  const cached = consumedJobCache.get(jobId);
  if (cached) return cached;

  if (typeof window === 'undefined') return null;

  const now = Date.now();
  cleanupExpiredPersonnelPrintJobs(now);

  const storageKey = `${PERSONNEL_PRINT_JOB_PREFIX}${jobId}`;

  const tryRead = (storage: Storage): PersonnelRosterPrintPayload | null => {
    try {
      const raw = storage.getItem(storageKey);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<StoredPrintJobEnvelope>;
      if (
        typeof parsed.expiresAt === 'number' &&
        parsed.expiresAt >= now &&
        parsed.payload &&
        Array.isArray(parsed.payload.rows)
      ) {
        return parsed.payload;
      }
      storage.removeItem(storageKey);
    } catch {
      // Ignore parse/storage errors
    }
    return null;
  };

  const fromSession = tryRead(window.sessionStorage);
  const resolved = fromSession ?? tryRead(window.localStorage);

  if (resolved) {
    consumedJobCache.set(jobId, resolved);
    try {
      window.localStorage.removeItem(storageKey);
    } catch {
      // Ignore
    }
    return resolved;
  }

  return null;
}
