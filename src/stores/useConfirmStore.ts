import { create } from 'zustand';

export type ConfirmDialogVariant = 'emerald' | 'warning' | 'danger' | 'logout';
export type ConfirmButtonTone = 'emerald' | 'warning' | 'danger';

export interface ConfirmChangeItem {
  label: string;
  keyName?: string;
  oldValue?: string | null;
  newValue?: string | null;
  monospace?: boolean;
}

export interface ConfirmTargetCard {
  icon?: string;
  title: string;
  badge?: string;
  subtitle?: string;
}

export interface ConfirmWarningNote {
  tone?: 'danger' | 'warning' | 'info';
  icon?: string;
  text: string;
}

export interface ConfirmUserCard {
  initials: string;
  name: string;
  username?: string;
  role?: string;
  org?: string;
}

export interface ConfirmInputConfig {
  label?: string;
  placeholder?: string;
  defaultValue?: string;
  maxLength?: number;
}

export interface ConfirmDialogOptions {
  variant?: ConfirmDialogVariant;
  confirmTone?: ConfirmButtonTone;
  title: string;
  subtitle?: string;
  message?: string;
  /** Full Font Awesome class (e.g. `fa-solid fa-sliders` or `fa-brands fa-google-drive`) or short icon name (`fa-trash-can`). */
  icon?: string;
  confirmText?: string;
  cancelText?: string;
  confirmIcon?: string;
  hideCancel?: boolean;
  maxWidth?: 'sm' | 'md' | 'lg';
  changes?: ConfirmChangeItem[];
  targetCard?: ConfirmTargetCard;
  warningNote?: ConfirmWarningNote;
  userCard?: ConfirmUserCard;
  input?: ConfirmInputConfig;
}

export interface PromptDialogResult {
  confirmed: boolean;
  value: string;
}

interface PendingConfirm {
  id: number;
  options: ConfirmDialogOptions;
  resolve: (result: PromptDialogResult) => void;
}

interface ConfirmStoreState {
  current: PendingConfirm | null;
  openConfirm: (options: ConfirmDialogOptions) => Promise<PromptDialogResult>;
  respond: (confirmed: boolean, value?: string) => void;
}

let seq = 0;

export const useConfirmStore = create<ConfirmStoreState>((set, get) => ({
  current: null,

  openConfirm: (options) => {
    const prev = get().current;
    if (prev) {
      prev.resolve({ confirmed: false, value: '' });
    }

    return new Promise<PromptDialogResult>((resolve) => {
      seq += 1;
      set({
        current: {
          id: seq,
          options,
          resolve,
        },
      });
    });
  },

  respond: (confirmed, value = '') => {
    const active = get().current;
    if (!active) return;
    // Clear dialog state synchronously BEFORE resolving so React unmounts the dialog immediately
    // (structurally eliminates any animation-teardown deadlock during route transitions like logout).
    set({ current: null });
    active.resolve({ confirmed, value });
  },
}));

/**
 * Imperative async confirmation dialog helper (100% Native React + Tailwind CSS).
 * Returns `true` when confirmed, `false` when cancelled / closed via Escape / backdrop.
 */
export async function confirmDialog(options: ConfirmDialogOptions): Promise<boolean> {
  const res = await useConfirmStore.getState().openConfirm(options);
  return res.confirmed;
}

/**
 * Imperative async prompt dialog with optional text input (Thai IME safe).
 */
export function promptDialog(options: ConfirmDialogOptions): Promise<PromptDialogResult> {
  return useConfirmStore.getState().openConfirm(options);
}

/**
 * Imperative single-button alert dialog (replaces `showAlert`).
 */
export async function alertDialog(
  options: Omit<ConfirmDialogOptions, 'hideCancel'>
): Promise<void> {
  await useConfirmStore.getState().openConfirm({
    ...options,
    hideCancel: true,
    confirmText: options.confirmText ?? 'รับทราบ',
  });
}
