import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  useConfirmStore,
  type ConfirmButtonTone,
  type ConfirmDialogVariant,
  type ConfirmWarningNote,
} from '@/stores/useConfirmStore';

const WIDTH_CLASSES = {
  sm: 'max-w-sm',
  md: 'max-w-md',
  lg: 'max-w-lg',
} as const;

function normalizeFaClass(icon: string | undefined, fallback: string): string {
  const raw = (icon || fallback).trim();
  if (/^fa-(solid|regular|brands)\s/.test(raw)) return raw;
  return `fa-solid ${raw}`;
}

function getDefaultIcon(variant: ConfirmDialogVariant): string {
  if (variant === 'danger') return 'fa-solid fa-trash-can';
  if (variant === 'warning') return 'fa-solid fa-triangle-exclamation';
  if (variant === 'logout') return 'fa-solid fa-right-from-bracket';
  return 'fa-solid fa-floppy-disk';
}

const WARNING_TONE_CLASSES: Record<
  NonNullable<ConfirmWarningNote['tone']>,
  { box: string; icon: string; defaultIcon: string }
> = {
  danger: {
    box: 'bg-rose-50 dark:bg-rose-950/35 border-rose-200 dark:border-rose-800/70 text-rose-800 dark:text-rose-200',
    icon: 'text-rose-600 dark:text-rose-400',
    defaultIcon: 'fa-solid fa-triangle-exclamation',
  },
  warning: {
    box: 'bg-amber-50 dark:bg-amber-950/35 border-amber-200 dark:border-amber-800/70 text-amber-800 dark:text-amber-200',
    icon: 'text-amber-600 dark:text-amber-400',
    defaultIcon: 'fa-solid fa-shield-halved',
  },
  info: {
    box: 'bg-emerald-50/75 dark:bg-emerald-950/35 border-emerald-200/80 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-200',
    icon: 'text-[#00744B] dark:text-emerald-400',
    defaultIcon: 'fa-solid fa-shield-halved',
  },
};

const CONFIRM_BTN_TONE_CLASSES: Record<ConfirmButtonTone, string> = {
  emerald: 'bg-[#00744B] hover:bg-[#005B2E] focus:ring-[#00744B]/50',
  warning: 'bg-amber-600 hover:bg-amber-700 focus:ring-amber-500/50',
  danger: 'bg-rose-600 hover:bg-rose-700 focus:ring-rose-500/50',
};

export function ConfirmDialog() {
  const current = useConfirmStore((s) => s.current);
  const respond = useConfirmStore((s) => s.respond);
  const titleId = useId();
  const inputId = useId();
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const confirmBtnRef = useRef<HTMLButtonElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const [inputValue, setInputValue] = useState('');

  const currentId = current?.id ?? null;
  const variant: ConfirmDialogVariant = current?.options.variant ?? 'emerald';
  const hasInput = Boolean(current?.options.input);
  const hideCancel = Boolean(current?.options.hideCancel);
  const defaultInputValue = current?.options.input?.defaultValue ?? '';

  // Reset controlled prompt input whenever a new dialog opens
  useEffect(() => {
    setInputValue(defaultInputValue);
  }, [currentId, defaultInputValue]);

  useEffect(() => {
    if (!currentId) return undefined;

    const alreadyLocked = document.body.classList.contains('bma-modal-open');
    if (!alreadyLocked) {
      document.body.classList.add('bma-modal-open');
    }

    // Safe focus order: (1) prompt input, (2) Cancel button on danger/logout when visible, (3) Confirm button
    const targetEl = hasInput
      ? inputRef.current
      : (variant === 'danger' || variant === 'logout') && !hideCancel
        ? cancelBtnRef.current
        : confirmBtnRef.current;
    targetEl?.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        respond(false, '');
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);

    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      if (!alreadyLocked) {
        document.body.classList.remove('bma-modal-open');
      }
    };
  }, [currentId, respond, variant, hasInput, hideCancel]);

  if (!current || typeof document === 'undefined') return null;

  const { options } = current;
  const isDanger = variant === 'danger';
  const isWarning = variant === 'warning';
  const isLogout = variant === 'logout';

  const maxWidthKey =
    options.maxWidth ??
    (isLogout ? 'sm' : options.changes?.some((c) => c.monospace) ? 'lg' : 'md');

  const topBarClass = isDanger
    ? 'bg-gradient-to-r from-rose-500 to-red-600'
    : isWarning
      ? 'bg-gradient-to-r from-amber-400 to-amber-600'
      : 'bg-gradient-to-r from-[#005B2E] via-[#00744B] to-[#00C08A]';

  const iconBadgeClass = isDanger
    ? 'bg-rose-500/12 text-rose-600 dark:text-rose-400 ring-1 ring-rose-500/20'
    : isWarning
      ? 'bg-amber-500/12 text-amber-600 dark:text-amber-400 ring-1 ring-amber-500/20'
      : 'bg-emerald-500/12 text-[#00744B] dark:text-emerald-300 ring-1 ring-emerald-500/20';

  const targetIconClass = isDanger
    ? 'bg-rose-500/12 text-rose-600 dark:text-rose-400'
    : isWarning
      ? 'bg-amber-500/12 text-amber-600 dark:text-amber-400'
      : 'bg-emerald-500/12 text-[#00744B] dark:text-emerald-300';

  const iconClass = normalizeFaClass(options.icon, getDefaultIcon(variant));
  const confirmBtnIconClass = options.confirmIcon
    ? normalizeFaClass(options.confirmIcon, '')
    : options.hideCancel
      ? 'fa-solid fa-check'
      : isDanger
        ? 'fa-solid fa-trash-can'
        : isLogout
          ? 'fa-solid fa-right-from-bracket'
          : isWarning
            ? 'fa-solid fa-check'
            : 'fa-solid fa-floppy-disk';

  const confirmTone: ConfirmButtonTone =
    options.confirmTone ??
    (isDanger || isLogout ? 'danger' : isWarning ? 'warning' : 'emerald');

  const cancelLabel = options.cancelText ?? (isLogout ? 'อยู่ในระบบต่อ' : 'ยกเลิก');
  const confirmLabel =
    options.confirmText ??
    (options.hideCancel
      ? 'รับทราบ'
      : isDanger
        ? 'ยืนยันลบ'
        : isLogout
          ? 'ออกจากระบบทันที'
          : isWarning
            ? 'ยืนยัน'
            : 'ยืนยันบันทึก');

  const warningTone = options.warningNote
    ? WARNING_TONE_CLASSES[
        options.warningNote.tone ?? (isDanger ? 'danger' : isWarning ? 'warning' : 'info')
      ]
    : null;

  const handleConfirm = () => {
    respond(true, options.input ? inputValue : '');
  };

  return createPortal(
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={titleId}
      style={{ zIndex: 99990 }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          respond(false, '');
        }
      }}
      className="fixed inset-0 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4"
    >
      <div
        className={`bma-confirm-enter w-full ${WIDTH_CLASSES[maxWidthKey]} rounded-2xl bg-white dark:bg-[#11231B] border border-slate-200/90 dark:border-[#244737] shadow-2xl overflow-hidden`}
      >
        {/* Subtle 4px top accent line (Headerless Unified Card — aligned with Vehicle App) */}
        <div className={`h-1 w-full ${topBarClass}`} />

        {isLogout ? (
          <div className="p-6 pb-4 text-center relative">
            <button
              type="button"
              onClick={() => respond(false, '')}
              aria-label="ปิดหน้าต่าง"
              className="absolute top-4 right-4 w-8 h-8 rounded-xl text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/10 flex items-center justify-center transition"
            >
              <i className="fa-solid fa-xmark" />
            </button>

            <div
              className={`w-12 h-12 mx-auto rounded-2xl ${iconBadgeClass} flex items-center justify-center text-xl`}
            >
              <i className={iconClass} />
            </div>

            <h3
              id={titleId}
              className="font-extrabold text-base text-slate-900 dark:text-white mt-3 leading-snug"
            >
              {options.title}
            </h3>
            {options.subtitle && (
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                {options.subtitle}
              </p>
            )}

            {options.userCard && (
              <div className="mt-4 rounded-xl bg-slate-50/90 dark:bg-[#163024] border border-slate-200/80 dark:border-[#244737] p-3 flex items-center gap-3 text-left">
                <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-[#00744B] to-[#00A368] text-white font-extrabold text-sm flex items-center justify-center shrink-0">
                  {options.userCard.initials}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="font-extrabold text-sm text-slate-800 dark:text-white truncate">
                    {options.userCard.name}
                  </div>
                  {(options.userCard.username || options.userCard.role) && (
                    <div className="flex flex-wrap items-center gap-1.5 mt-0.5 min-w-0">
                      {options.userCard.username && (
                        <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          @{options.userCard.username}
                        </span>
                      )}
                      {options.userCard.role && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-[#00744B] dark:text-emerald-300 shrink-0">
                          {options.userCard.role}
                        </span>
                      )}
                    </div>
                  )}
                  {options.userCard.org && (
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                      {options.userCard.org}
                    </div>
                  )}
                </div>
              </div>
            )}

            {options.message && (
              <p className="mt-3 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                {options.message}
              </p>
            )}

            {options.warningNote && warningTone && (
              <div
                className={`mt-3 rounded-xl border px-3 py-2 flex items-center gap-2 text-[11px] text-left ${warningTone.box}`}
              >
                <i
                  className={`${normalizeFaClass(options.warningNote.icon, warningTone.defaultIcon)} ${warningTone.icon} shrink-0`}
                />
                <span>{options.warningNote.text}</span>
              </div>
            )}
          </div>
        ) : (
          <div className="p-6 pb-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3.5 min-w-0">
                <div
                  className={`w-11 h-11 rounded-2xl ${iconBadgeClass} flex items-center justify-center shrink-0 text-lg`}
                >
                  <i className={iconClass} />
                </div>
                <div className="min-w-0 pt-0.5">
                  <h3
                    id={titleId}
                    className="font-extrabold text-base text-slate-900 dark:text-white leading-snug"
                  >
                    {options.title}
                  </h3>
                  {options.subtitle && (
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {options.subtitle}
                    </p>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => respond(false, '')}
                aria-label="ปิดหน้าต่าง"
                className="w-8 h-8 rounded-xl text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/10 flex items-center justify-center shrink-0 transition"
              >
                <i className="fa-solid fa-xmark" />
              </button>
            </div>

            {options.message && (
              <p className="mt-3.5 text-sm text-slate-600 dark:text-slate-300 leading-relaxed whitespace-pre-line">
                {options.message}
              </p>
            )}

            {options.targetCard && (
              <div className="mt-4 rounded-xl bg-slate-50/90 dark:bg-[#163024] border border-slate-200/80 dark:border-[#244737] p-3.5 flex items-center gap-3">
                <div
                  className={`w-10 h-10 rounded-xl ${targetIconClass} flex items-center justify-center shrink-0`}
                >
                  <i className={normalizeFaClass(options.targetCard.icon, 'fa-solid fa-circle-info')} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-extrabold text-sm text-slate-800 dark:text-white break-words">
                      {options.targetCard.title}
                    </span>
                    {options.targetCard.badge && (
                      <code className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-slate-200/90 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                        {options.targetCard.badge}
                      </code>
                    )}
                  </div>
                  {options.targetCard.subtitle && (
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                      {options.targetCard.subtitle}
                    </p>
                  )}
                </div>
              </div>
            )}

            {options.changes && options.changes.length > 0 && (
              <div className="mt-4 space-y-2.5 max-h-[44vh] overflow-y-auto pr-0.5">
                {options.changes.map((item, idx) => {
                  const hasOld = Boolean(item.oldValue && item.oldValue.trim());
                  const hasNew = Boolean(item.newValue && item.newValue.trim());
                  const valueFontClass = item.monospace
                    ? 'font-mono text-[11px] break-all'
                    : 'text-xs break-words';

                  return (
                    <div
                      key={`${item.keyName || item.label}-${idx}`}
                      className="rounded-xl bg-slate-50/90 dark:bg-[#163024] border border-slate-200/80 dark:border-[#244737] p-3 space-y-1.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-extrabold text-slate-800 dark:text-white">
                          {item.label}
                        </span>
                        {item.keyName && (
                          <code className="text-[10px] px-1.5 py-0.5 rounded bg-slate-200/70 dark:bg-slate-800 text-slate-500 dark:text-slate-300">
                            {item.keyName}
                          </code>
                        )}
                      </div>

                      <div className="flex items-start gap-2">
                        <span className="shrink-0 px-1.5 py-0.5 rounded text-[10px] font-bold bg-slate-200/90 dark:bg-slate-700 text-slate-600 dark:text-slate-300 mt-0.5">
                          เดิม
                        </span>
                        {hasOld ? (
                          <span
                            className={`${valueFontClass} text-slate-500 dark:text-slate-400 ${
                              item.monospace ? '' : 'line-through'
                            }`}
                          >
                            {item.oldValue}
                          </span>
                        ) : (
                          <span className="text-xs text-slate-400 italic">(ว่าง)</span>
                        )}
                      </div>

                      <div className="flex items-start gap-2">
                        <span className="shrink-0 px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-500/15 text-[#00744B] dark:text-emerald-300 mt-0.5">
                          ใหม่
                        </span>
                        {hasNew ? (
                          <span
                            className={`${valueFontClass} font-bold text-[#00744B] dark:text-emerald-300`}
                          >
                            {item.newValue}
                          </span>
                        ) : (
                          <span className="text-xs text-amber-600 dark:text-amber-400 italic">
                            (ล้างค่าเป็นว่าง)
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {options.input && (
              <div className="mt-4 space-y-1.5">
                {options.input.label && (
                  <label
                    htmlFor={inputId}
                    className="block text-xs font-bold text-slate-700 dark:text-slate-200"
                  >
                    {options.input.label}
                  </label>
                )}
                <input
                  ref={inputRef}
                  id={inputId}
                  type="text"
                  value={inputValue}
                  maxLength={options.input.maxLength}
                  placeholder={options.input.placeholder}
                  onChange={(e) => setInputValue(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      handleConfirm();
                    }
                  }}
                  className={`w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#244737] bg-white dark:bg-[#163024] text-xs text-slate-800 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 ${
                    isDanger
                      ? 'focus:ring-rose-500/35 focus:border-rose-500'
                      : 'focus:ring-[#00744B]/35 focus:border-[#00744B]'
                  }`}
                />
              </div>
            )}

            {options.warningNote && warningTone && (
              <div
                className={`mt-3.5 rounded-xl border p-3 flex items-start gap-2.5 text-xs leading-relaxed ${warningTone.box}`}
              >
                <i
                  className={`${normalizeFaClass(options.warningNote.icon, warningTone.defaultIcon)} ${warningTone.icon} mt-0.5 shrink-0`}
                />
                <span>{options.warningNote.text}</span>
              </div>
            )}
          </div>
        )}

        {/* Unified Action Footer */}
        <div
          className={`px-6 py-4 bg-slate-50/75 dark:bg-[#163024]/65 border-t border-slate-100 dark:border-[#244737] ${
            isLogout && !options.hideCancel
              ? 'grid grid-cols-2 gap-2.5'
              : 'flex items-center justify-end gap-2.5'
          }`}
        >
          {!options.hideCancel && (
            <button
              ref={cancelBtnRef}
              type="button"
              onClick={() => respond(false, '')}
              className={`px-4 py-2 rounded-xl text-xs font-bold transition inline-flex items-center justify-center gap-1.5 ${
                isDanger
                  ? 'border-2 border-[#00744B]/35 dark:border-emerald-500/35 bg-white dark:bg-[#11231B] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/5 focus:outline-none focus:ring-2 focus:ring-[#00744B]/40'
                  : 'border border-slate-300 dark:border-[#244737] bg-white dark:bg-[#11231B] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/5 focus:outline-none focus:ring-2 focus:ring-slate-300 dark:focus:ring-emerald-500/30'
              }`}
            >
              <span>{cancelLabel}</span>
            </button>
          )}

          <button
            ref={confirmBtnRef}
            type="button"
            onClick={handleConfirm}
            className={`px-4 py-2 rounded-xl text-xs font-bold text-white shadow-sm transition inline-flex items-center justify-center gap-1.5 focus:outline-none focus:ring-2 ${CONFIRM_BTN_TONE_CLASSES[confirmTone]}`}
          >
            <i className={confirmBtnIconClass} />
            <span>{confirmLabel}</span>
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
