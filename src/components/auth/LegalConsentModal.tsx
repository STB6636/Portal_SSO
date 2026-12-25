import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ResponsiveModal } from '@/components/common/ResponsiveModal';
import { securityService } from '@/services/securityService';
import { formatThaiDateTime } from '@/lib/thaiDate';
import { useUiStore } from '@/stores/useUiStore';
import {
  LEGAL_CONSENT_CHECKBOXES,
  LEGAL_CONSENT_VERSION,
  LEGAL_DOCUMENT_CODE,
  LEGAL_DOCUMENT_HEADER,
  LEGAL_PREAMBLE,
  LEGAL_REFERENCE_LINKS,
  LEGAL_SECTIONS,
  computeLegalDocumentHash,
} from '@/constants/legalAgreementContent';

export interface LegalConsentModalProps {
  open: boolean;
  version?: string;
  acceptedViaApp?: string;
  readOnly?: boolean;
  acceptedAt?: string | null;
  documentCode?: string | null;
  documentHash?: string | null;
  signerFullName?: string | null;
  signerPosition?: string | null;
  onAccepted?: (result: { consent_version: string; accepted_at: string }) => void;
  onDeclineLogout?: () => void;
  onClose?: () => void;
}

const SECTION_ICONS: Record<string, string> = {
  'part-1': 'fa-user-shield',
  'part-2': 'fa-file-signature',
  'part-3': 'fa-shield-halved',
  'part-4': 'fa-file-contract',
};

function formatShortHash(hash: string): string {
  const clean = hash.trim();
  if (clean.length <= 24) return clean;
  return `${clean.slice(0, 14)}…${clean.slice(-10)}`;
}

export function LegalConsentModal({
  open,
  version = LEGAL_CONSENT_VERSION,
  acceptedViaApp = 'PORTAL_SSO',
  readOnly = false,
  acceptedAt = null,
  documentCode = null,
  documentHash = null,
  signerFullName = null,
  signerPosition = null,
  onAccepted,
  onDeclineLogout,
  onClose,
}: LegalConsentModalProps) {
  const showToast = useUiStore((s) => s.showToast);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const [hasScrolledToBottom, setHasScrolledToBottom] = useState(false);
  const [scrollProgress, setScrollProgress] = useState(0);
  const [termsChecked, setTermsChecked] = useState(false);
  const [personalDataChecked, setPersonalDataChecked] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const submittingRef = useRef(false);

  const resolvedDocumentCode =
    documentCode ||
    (version === LEGAL_CONSENT_VERSION
      ? LEGAL_DOCUMENT_CODE
      : `BMA-CLEO-SSO-LEGAL-${version}`);

  const displayProgress = hasScrolledToBottom ? 100 : scrollProgress;
  const hasEvidenceRecord = Boolean(acceptedAt || documentHash || signerFullName);

  const evaluateScrollPosition = useCallback(
    (el: HTMLDivElement | null, isInitialCheck: boolean) => {
      if (!el) return;
      if (isInitialCheck) {
        // Only auto-unlock when layout actually has non-zero dimensions and does not overflow
        if (el.clientHeight > 0 && el.scrollHeight > 0 && el.scrollHeight <= el.clientHeight + 16) {
          setHasScrolledToBottom(true);
          setScrollProgress(100);
        }
        return;
      }

      if (el.clientHeight > 0 && el.scrollHeight > 0) {
        const maxScroll = el.scrollHeight - el.clientHeight;
        if (maxScroll <= 16 || el.scrollTop + el.clientHeight >= el.scrollHeight - 16) {
          setHasScrolledToBottom(true);
          setScrollProgress(100);
        } else {
          const pct = Math.min(99, Math.max(0, Math.round((el.scrollTop / maxScroll) * 100)));
          setScrollProgress(pct);
        }
      }
    },
    []
  );

  useEffect(() => {
    if (!open) {
      setHasScrolledToBottom(false);
      setScrollProgress(0);
      setTermsChecked(false);
      setPersonalDataChecked(false);
      setSubmitting(false);
      submittingRef.current = false;
      setErrorMsg(null);
      return;
    }
    if (readOnly) return;

    const checkNow = () => evaluateScrollPosition(scrollContainerRef.current, true);
    const rafId = window.requestAnimationFrame(checkNow);
    window.addEventListener('resize', checkNow);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', checkNow);
    };
  }, [open, readOnly, evaluateScrollPosition]);

  const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
    if (readOnly) return;
    evaluateScrollPosition(e.currentTarget, false);
  };

  const handleCopyHash = async (hash: string) => {
    try {
      await navigator.clipboard.writeText(hash);
      showToast('คัดลอกค่าแฮช SHA-256 ของข้อตกลงแล้ว', 'success');
    } catch {
      showToast('ไม่สามารถคัดลอกอัตโนมัติได้ กรุณาคัดลอกด้วยตนเอง', 'warning');
    }
  };

  const handleAccept = async () => {
    if (
      readOnly ||
      !hasScrolledToBottom ||
      !termsChecked ||
      !personalDataChecked ||
      submitting ||
      submittingRef.current
    ) {
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const consentDocumentHash = await computeLegalDocumentHash();
      const res = await securityService.acceptConsent({
        consent_version: version,
        accepted_via_app: acceptedViaApp,
        document_code: resolvedDocumentCode,
        consent_document_hash: consentDocumentHash || null,
        terms_acknowledged: true,
        personal_data_consented: true,
      });
      showToast('บันทึกความยินยอมตามข้อตกลงเรียบร้อยแล้ว', 'success');
      onAccepted?.({
        consent_version: res.consent_version || version,
        accepted_at: res.accepted_at || new Date().toISOString(),
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'ไม่สามารถบันทึกความยินยอมได้ กรุณาลองใหม่อีกครั้ง';
      setErrorMsg(message);
      showToast(message, 'error');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const canAccept = hasScrolledToBottom && termsChecked && personalDataChecked && !submitting;

  return (
    <ResponsiveModal
      open={open}
      onClose={readOnly ? onClose : undefined}
      title="ข้อตกลงเงื่อนไขการใช้งาน คำประกาศความเป็นส่วนตัว และธุรกรรมอิเล็กทรอนิกส์"
      subtitle={`รหัสเอกสาร ${resolvedDocumentCode} · เวอร์ชัน ${version}`}
      icon="fa-scale-balanced"
      maxWidthClass="max-w-3xl"
      zIndexClass={readOnly ? 'z-[9995]' : 'z-[9996]'}
      footer={
        readOnly ? (
          <div className="w-full flex items-center justify-between gap-2 flex-wrap">
            {acceptedAt && (
              <span className="text-xs text-emerald-700 dark:text-emerald-400 font-semibold">
                <i className="fa-solid fa-circle-check mr-1.5" />
                ยินยอมเมื่อ {formatThaiDateTime(acceptedAt)}
              </span>
            )}
            <button type="button" onClick={onClose} className="bma-btn-primary text-xs ml-auto">
              ปิดหน้าต่าง
            </button>
          </div>
        ) : (
          <div className="w-full flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5">
            <button
              type="button"
              onClick={onDeclineLogout}
              disabled={submitting}
              className="bma-btn-outline text-xs justify-center text-rose-600 dark:text-rose-400 border-rose-300 dark:border-rose-800 hover:bg-rose-50 dark:hover:bg-rose-950/40 disabled:opacity-50"
            >
              <i className="fa-solid fa-right-from-bracket" />
              <span>ออกจากระบบ</span>
            </button>
            <button
              type="button"
              data-testid="legal-consent-accept-btn"
              disabled={!canAccept}
              onClick={() => void handleAccept()}
              className="bma-btn-primary text-xs justify-center disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <i className={`fa-solid ${submitting ? 'fa-spinner fa-spin' : 'fa-check-double'}`} />
              <span>ยืนยันและยอมรับข้อตกลงเข้าสู่ระบบ Portal SSO</span>
            </button>
          </div>
        )
      }
    >
      <div className="space-y-4">
        {/* Read-Only Mode: Immutable Evidence Summary Banner */}
        {readOnly && (
          <div
            data-testid="legal-consent-evidence-banner"
            className="rounded-2xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 p-3.5 sm:p-4 space-y-2.5 text-xs"
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 font-extrabold text-[#005C3B] dark:text-emerald-300">
                <i className="fa-solid fa-certificate" />
                <span>หลักฐานการบันทึกความยินยอมทางอิเล็กทรอนิกส์ (Immutable Evidence)</span>
              </div>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-emerald-100 text-emerald-800 dark:bg-emerald-900/70 dark:text-emerald-200">
                เวอร์ชัน {version}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1.5 text-[11px] text-slate-700 dark:text-slate-200">
              <div>
                <span className="text-slate-500 dark:text-slate-400">รหัสเอกสาร: </span>
                <strong className="font-mono">{resolvedDocumentCode}</strong>
              </div>
              <div>
                <span className="text-slate-500 dark:text-slate-400">ช่องทางแอปพลิเคชัน: </span>
                <strong>{hasEvidenceRecord ? acceptedViaApp || 'PORTAL_SSO' : '-'}</strong>
              </div>
              <div>
                <span className="text-slate-500 dark:text-slate-400">ผู้ลงนามขณะกดยินยอม: </span>
                <strong>{signerFullName || '-'}</strong>
                {signerPosition ? (
                  <span className="text-slate-600 dark:text-slate-300"> ({signerPosition})</span>
                ) : null}
              </div>
              <div>
                <span className="text-slate-500 dark:text-slate-400">วัน-เวลาที่ยินยอม: </span>
                <strong>{acceptedAt ? formatThaiDateTime(acceptedAt) : '-'}</strong>
              </div>
            </div>

            {documentHash && (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-emerald-200/80 dark:border-emerald-800/70">
                <div className="min-w-0 flex items-center gap-1.5 text-[11px]">
                  <span className="text-slate-500 dark:text-slate-400 shrink-0">SHA-256:</span>
                  <code
                    data-testid="legal-consent-evidence-hash"
                    title={documentHash}
                    className="px-2 py-0.5 rounded-md bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-800 font-mono text-[10px] text-slate-800 dark:text-emerald-200 truncate"
                  >
                    {formatShortHash(documentHash)}
                  </code>
                </div>
                <button
                  type="button"
                  data-testid="legal-consent-copy-hash-btn"
                  onClick={() => void handleCopyHash(documentHash)}
                  className="px-2.5 py-1 rounded-lg border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-900 hover:bg-emerald-100/60 dark:hover:bg-emerald-900/50 text-[11px] font-bold text-[#005C3B] dark:text-emerald-300 transition shrink-0"
                >
                  <i className="fa-regular fa-copy mr-1" />
                  คัดลอกค่าแฮช
                </button>
              </div>
            )}
          </div>
        )}

        {/* Active Mode: Reading Progress Bar & Scroll Hint */}
        {!readOnly && (
          <div className="space-y-2">
            <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900/60 px-3.5 py-2.5 space-y-1.5">
              <div className="flex items-center justify-between text-[11px] font-bold">
                <span className="text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                  <i className="fa-solid fa-book-open-reader text-[#00744B] dark:text-emerald-400" />
                  <span>ความคืบหน้าการอ่านข้อตกลง</span>
                </span>
                <span
                  data-testid="legal-consent-progress-label"
                  className={
                    hasScrolledToBottom
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-amber-700 dark:text-amber-300'
                  }
                >
                  {displayProgress}%
                </span>
              </div>
              <div
                role="progressbar"
                data-testid="legal-consent-progress-bar"
                aria-valuenow={displayProgress}
                aria-valuemin={0}
                aria-valuemax={100}
                className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden"
              >
                <div
                  className={`h-full rounded-full transition-all duration-150 ${
                    hasScrolledToBottom ? 'bg-emerald-600' : 'bg-[#00744B]'
                  }`}
                  style={{ width: `${displayProgress}%` }}
                />
              </div>
            </div>

            {!hasScrolledToBottom && (
              <div
                data-testid="legal-consent-scroll-hint"
                className="rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 px-3.5 py-2.5 text-xs font-bold text-amber-900 dark:text-amber-200 flex items-center gap-2"
              >
                <i className="fa-solid fa-angles-down text-amber-600 dark:text-amber-400 animate-bounce" />
                <span>กรุณาเลื่อนอ่านข้อตกลงให้จบจนถึงด้านล่างสุด (100%) ก่อนทำเครื่องหมายยินยอม</span>
              </div>
            )}
          </div>
        )}

        {/* Canonical Legal Agreement Document */}
        <div
          ref={scrollContainerRef}
          data-testid="legal-consent-scroll-box"
          onScroll={handleScroll}
          className="overflow-y-auto max-h-[50vh] rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-800/60 p-4 sm:p-6 space-y-5 text-xs sm:text-[13px] leading-relaxed text-slate-700 dark:text-slate-200"
        >
          {/* Document Header */}
          <div className="text-center space-y-1.5 pb-4 border-b border-slate-200 dark:border-slate-700">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-100/80 dark:bg-emerald-950/70 text-[#005C3B] dark:text-emerald-300 text-[11px] font-extrabold font-mono">
              <span>{resolvedDocumentCode}</span>
              <span>·</span>
              <span>เวอร์ชัน {version}</span>
            </div>
            <h3 className="font-extrabold text-sm sm:text-base text-slate-900 dark:text-white leading-snug pt-1">
              {LEGAL_DOCUMENT_HEADER.title}
            </h3>
            <p className="text-[11px] sm:text-xs text-slate-600 dark:text-slate-300">
              {LEGAL_DOCUMENT_HEADER.subtitle}
            </p>
          </div>

          {/* Preamble & 6 Definitions */}
          <section className="space-y-2.5">
            <h4 className="font-extrabold text-sm text-[#005C3B] dark:text-emerald-400 flex items-center gap-2">
              <i className="fa-solid fa-book-bookmark" />
              <span>{LEGAL_PREAMBLE.heading}</span>
            </h4>
            <p>{LEGAL_PREAMBLE.intro}</p>
            <p className="font-semibold text-slate-800 dark:text-slate-100">
              {LEGAL_PREAMBLE.definitionsLead}
            </p>
            <dl className="space-y-2 pl-2 border-l-2 border-emerald-200 dark:border-emerald-800">
              {LEGAL_PREAMBLE.definitions.map((def, idx) => (
                <div key={idx} className="pl-2.5">
                  <dt className="inline font-bold text-slate-900 dark:text-white">{def.term} </dt>
                  <dd className="inline">{def.text}</dd>
                </div>
              ))}
            </dl>
          </section>

          {/* Parts 1-4 */}
          {LEGAL_SECTIONS.map((section) => (
            <React.Fragment key={section.id}>
              <hr className="border-slate-200 dark:border-slate-700" />
              <section className="space-y-3">
                <h4 className="font-extrabold text-sm text-[#005C3B] dark:text-emerald-400 flex items-center gap-2">
                  <i className={`fa-solid ${SECTION_ICONS[section.id] || 'fa-scale-balanced'}`} />
                  <span>{section.title}</span>
                </h4>
                {section.intro && <p>{section.intro}</p>}

                <div className="space-y-3.5">
                  {section.subsections.map((sub, subIdx) => (
                    <div key={subIdx} className="space-y-2">
                      <h5 className="font-bold text-slate-900 dark:text-white">{sub.heading}</h5>

                      {sub.paragraphs?.map((para, pIdx) => (
                        <p key={pIdx}>{para}</p>
                      ))}

                      {sub.bullets && sub.bullets.length > 0 && (
                        <ul className="list-disc pl-5 space-y-1.5">
                          {sub.bullets.map((item, bIdx) => (
                            <li key={bIdx}>
                              {item.lead ? <strong>{item.lead} </strong> : null}
                              {item.text}
                            </li>
                          ))}
                        </ul>
                      )}

                      {sub.numbered && sub.numbered.length > 0 && (
                        <ol className="list-decimal pl-5 space-y-1.5">
                          {sub.numbered.map((item, nIdx) => (
                            <li key={nIdx}>
                              {item.lead ? <strong>{item.lead} </strong> : null}
                              {item.text}
                            </li>
                          ))}
                        </ol>
                      )}

                      {sub.footerNote && (
                        <div className="rounded-xl bg-white/80 dark:bg-slate-900/50 border border-slate-200 dark:border-slate-700 px-3 py-2 text-[11px] sm:text-xs text-slate-600 dark:text-slate-300">
                          {sub.footerNote}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </section>
            </React.Fragment>
          ))}

          {/* Reference Law Links */}
          <hr className="border-slate-200 dark:border-slate-700" />
          <section className="space-y-2">
            <h4 className="font-extrabold text-sm text-[#005C3B] dark:text-emerald-400 flex items-center gap-2">
              <i className="fa-solid fa-landmark" />
              <span>กฎหมายและระเบียบที่เกี่ยวข้อง (เอกสารอ้างอิง)</span>
            </h4>
            <ul className="space-y-1.5 pl-1">
              {LEGAL_REFERENCE_LINKS.map((link, idx) => (
                <li key={idx} className="flex items-start gap-2">
                  <i className="fa-solid fa-arrow-up-right-from-square text-[10px] mt-1 text-[#00744B] dark:text-emerald-400 shrink-0" />
                  <a
                    href={link.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[#005C3B] dark:text-emerald-300 hover:underline font-medium break-words"
                  >
                    {link.label}
                  </a>
                </li>
              ))}
            </ul>
          </section>
        </div>

        {/* Active Mode: Two Separate PDPA Checkboxes */}
        {!readOnly && (
          <div className="space-y-2.5">
            <label
              className={`flex items-start gap-2.5 p-3 rounded-xl border transition ${
                hasScrolledToBottom
                  ? 'border-emerald-300 dark:border-emerald-700 bg-emerald-50/70 dark:bg-emerald-950/30 cursor-pointer'
                  : 'border-slate-200 dark:border-slate-700 bg-slate-100/70 dark:bg-slate-800/40 opacity-60 cursor-not-allowed'
              }`}
            >
              <input
                type="checkbox"
                data-testid="legal-consent-checkbox-terms"
                disabled={!hasScrolledToBottom || submitting}
                checked={termsChecked}
                onChange={(e) => setTermsChecked(e.target.checked)}
                className="mt-0.5 w-4 h-4 rounded border-slate-300 text-[#00744B] focus:ring-[#00744B] disabled:cursor-not-allowed shrink-0"
              />
              <span className="space-y-1 text-xs">
                <span className="block font-extrabold text-slate-900 dark:text-white">
                  {LEGAL_CONSENT_CHECKBOXES.termsTitle}
                </span>
                <span className="block text-[11px] leading-relaxed text-slate-700 dark:text-slate-300 font-normal">
                  {LEGAL_CONSENT_CHECKBOXES.termsBody}
                </span>
              </span>
            </label>

            <label
              className={`flex items-start gap-2.5 p-3 rounded-xl border transition ${
                hasScrolledToBottom
                  ? 'border-emerald-300 dark:border-emerald-700 bg-emerald-50/70 dark:bg-emerald-950/30 cursor-pointer'
                  : 'border-slate-200 dark:border-slate-700 bg-slate-100/70 dark:bg-slate-800/40 opacity-60 cursor-not-allowed'
              }`}
            >
              <input
                type="checkbox"
                data-testid="legal-consent-checkbox-personal"
                disabled={!hasScrolledToBottom || submitting}
                checked={personalDataChecked}
                onChange={(e) => setPersonalDataChecked(e.target.checked)}
                className="mt-0.5 w-4 h-4 rounded border-slate-300 text-[#00744B] focus:ring-[#00744B] disabled:cursor-not-allowed shrink-0"
              />
              <span className="space-y-1 text-xs">
                <span className="block font-extrabold text-slate-900 dark:text-white">
                  {LEGAL_CONSENT_CHECKBOXES.personalDataTitle}
                </span>
                <span className="block text-[11px] leading-relaxed text-slate-700 dark:text-slate-300 font-normal">
                  {LEGAL_CONSENT_CHECKBOXES.personalDataBody}
                </span>
              </span>
            </label>

            {errorMsg && (
              <p className="text-xs font-semibold text-rose-600 dark:text-rose-400 flex items-center gap-1.5">
                <i className="fa-solid fa-circle-exclamation" />
                <span>{errorMsg}</span>
              </p>
            )}
          </div>
        )}
      </div>
    </ResponsiveModal>
  );
}
