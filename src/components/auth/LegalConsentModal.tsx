import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ResponsiveModal } from '@/components/common/ResponsiveModal';
import { securityService } from '@/services/securityService';
import { formatThaiDateTime } from '@/lib/thaiDate';
import { useUiStore } from '@/stores/useUiStore';

export interface LegalConsentModalProps {
  open: boolean;
  version?: string;
  acceptedViaApp?: string;
  readOnly?: boolean;
  acceptedAt?: string | null;
  onAccepted?: (result: { consent_version: string; accepted_at: string }) => void;
  onDeclineLogout?: () => void;
  onClose?: () => void;
}

export function LegalConsentModal({
  open,
  version = '2026.1',
  acceptedViaApp = 'PORTAL_SSO',
  readOnly = false,
  acceptedAt = null,
  onAccepted,
  onDeclineLogout,
  onClose,
}: LegalConsentModalProps) {
  const showToast = useUiStore((s) => s.showToast);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const [hasScrolledToBottom, setHasScrolledToBottom] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const evaluateScrollPosition = useCallback((el: HTMLDivElement | null, isInitialCheck: boolean) => {
    if (!el) return;
    if (isInitialCheck) {
      // Only auto-unlock when layout actually has non-zero dimensions and does not overflow
      if (el.clientHeight > 0 && el.scrollHeight > 0 && el.scrollHeight <= el.clientHeight + 16) {
        setHasScrolledToBottom(true);
      }
      return;
    }
    if (el.scrollHeight > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 16) {
      setHasScrolledToBottom(true);
    }
  }, []);

  useEffect(() => {
    if (!open) {
      setHasScrolledToBottom(false);
      setAgreed(false);
      setSubmitting(false);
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
    if (readOnly || hasScrolledToBottom) return;
    evaluateScrollPosition(e.currentTarget, false);
  };

  const handleAccept = async () => {
    if (readOnly || !hasScrolledToBottom || !agreed || submitting) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await securityService.acceptConsent({
        consent_version: version,
        accepted_via_app: acceptedViaApp,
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
      setSubmitting(false);
    }
  };

  const canAccept = hasScrolledToBottom && agreed && !submitting;

  return (
    <ResponsiveModal
      open={open}
      onClose={readOnly ? onClose : undefined}
      title="ข้อตกลงความยินยอมข้อมูลส่วนบุคคลและธุรกรรมอิเล็กทรอนิกส์"
      subtitle={`เวอร์ชัน ${version} · Portal SSO และระบบเว็บแอปพลิเคชันในสังกัด`}
      icon="fa-scale-balanced"
      maxWidthClass="max-w-2xl"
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
              <span>ยินยอมและดำเนินการต่อ</span>
            </button>
          </div>
        )
      }
    >
      <div className="space-y-4">
        {!readOnly && !hasScrolledToBottom && (
          <div
            data-testid="legal-consent-scroll-hint"
            className="rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 px-3.5 py-2.5 text-xs font-bold text-amber-900 dark:text-amber-200 flex items-center gap-2"
          >
            <i className="fa-solid fa-angles-down text-amber-600 dark:text-amber-400 animate-bounce" />
            <span>กรุณาเลื่อนอ่านข้อตกลงให้จบจนถึงด้านล่างสุดก่อนกดยอมรับ</span>
          </div>
        )}

        <div
          ref={scrollContainerRef}
          data-testid="legal-consent-scroll-box"
          onScroll={handleScroll}
          className="overflow-y-auto max-h-[50vh] rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-800/60 p-4 sm:p-5 space-y-5 text-xs sm:text-[13px] leading-relaxed text-slate-700 dark:text-slate-200"
        >
          <section className="space-y-2">
            <h4 className="font-extrabold text-sm text-[#005C3B] dark:text-emerald-400 flex items-center gap-2">
              <i className="fa-solid fa-user-shield" />
              <span>
                ส่วนที่ 1: ความยินยอมตามพระราชบัญญัติคุ้มครองข้อมูลส่วนบุคคล พ.ศ. 2562 (PDPA)
              </span>
            </h4>
            <p>
              เพื่อให้การปฏิบัติราชการ การบริหารจัดการบัญชีผู้ใช้งานแบบลงชื่อเข้าใช้ครั้งเดียว
              (Portal SSO) และการอนุมัติคำขอในระบบเว็บแอปพลิเคชันย่อยในสังกัดเป็นไปอย่างถูกต้อง
              โปร่งใส และตรวจสอบได้ หน่วยงานจำเป็นต้องเก็บรวบรวม ใช้ และเปิดเผยข้อมูลส่วนบุคคลของท่าน
              เฉพาะเท่าที่จำเป็นตามภารกิจของหน่วยงาน ได้แก่:
            </p>
            <ul className="list-disc pl-5 space-y-1.5">
              <li>
                <strong>ข้อมูลระบุตัวตนและตำแหน่งหน้าที่:</strong> ชื่อ-นามสกุล, ตำแหน่ง, ระดับตำแหน่ง,
                และสังกัดหน่วยงานตามทะเบียนประวัติบุคลากร
              </li>
              <li>
                <strong>ข้อมูลการติดต่อและความปลอดภัย:</strong> อีเมลส่วนตัวสำหรับรับรหัสผ่านแบบใช้ครั้งเดียว
                (OTP 2FA) และการแจ้งเตือนด้านความปลอดภัยของบัญชีผู้ใช้งาน
              </li>
              <li>
                <strong>ภาพลายมือชื่ออิเล็กทรอนิกส์:</strong> ไฟล์ภาพลายมือชื่อที่ท่านอัปโหลดหรือวาดไว้ในระบบ
                เพื่อใช้ประกอบเอกสารราชการ แบบฟอร์ม ก.พ. ๗ และคำขออนุมัติในระบบเว็บแอปย่อย
              </li>
              <li>
                <strong>บันทึกการเข้าใช้งาน (Audit Log):</strong> ข้อมูลวัน-เวลา การเข้าสู่ระบบ
                การอนุมัติคำขอ การเปลี่ยนแปลงข้อมูล และอุปกรณ์ที่ใช้ยืนยันตัวตน เพื่อการตรวจสอบความมั่นคงปลอดภัย
                และป้องกันการเข้าถึงโดยมิชอบ
              </li>
            </ul>
            <p>
              หน่วยงานจะจัดเก็บและคุ้มครองข้อมูลส่วนบุคคลของท่านตามมาตรการรักษาความมั่นคงปลอดภัยสารสนเทศของภาครัฐ
              และจะไม่เปิดเผยข้อมูลแก่บุคคลภายนอก เว้นแต่เป็นไปเพื่อการปฏิบัติราชการหรือตามที่กฎหมายกำหนด
            </p>
          </section>

          <hr className="border-slate-200 dark:border-slate-700" />

          <section className="space-y-2">
            <h4 className="font-extrabold text-sm text-[#005C3B] dark:text-emerald-400 flex items-center gap-2">
              <i className="fa-solid fa-file-signature" />
              <span>
                ส่วนที่ 2: การลงลายมือชื่ออิเล็กทรอนิกส์ตาม พ.ร.บ. ว่าด้วยธุรกรรมทางอิเล็กทรอนิกส์
                พ.ศ. 2544 (มาตรา 9)
              </span>
            </h4>
            <p>
              ข้าพเจ้ารับทราบและตกลงว่า การแสดงเจตนา การอนุมัติ การให้ความเห็นชอบ
              หรือการลงลายมือชื่ออิเล็กทรอนิกส์ผ่านบัญชีผู้ใช้งานของข้าพเจ้าในระบบ Portal SSO
              และระบบเว็บแอปพลิเคชันย่อยที่เชื่อมต่อกัน ซึ่งกระทำร่วมกับการยืนยันตัวตนของระบบ
              (Authentication / 2FA / Biometric) และการสร้างรหัสตรวจสอบความถูกต้องของเอกสาร
              (<strong>SHA-256 Tamper-Evident Hash</strong>)
              ถือเป็นลายมือชื่ออิเล็กทรอนิกส์ที่เชื่อถือได้ตามพระราชบัญญัติว่าด้วยธุรกรรมทางอิเล็กทรอนิกส์
              พ.ศ. 2544 มาตรา 9 และที่แก้ไขเพิ่มเติม
            </p>
            <p>
              การลงลายมือชื่ออิเล็กทรอนิกส์ดังกล่าว<strong>มีผลผูกพันทางกฎหมายเสมือนการลงลายมือชื่อด้วยตนเอง</strong>
              ทุกประการ ข้าพเจ้าตกลงจะเก็บรักษารหัสเข้าใช้ อุปกรณ์ยืนยันตัวตน และสิทธิ์การเข้าถึงบัญชีไว้เป็นความลับ
              ไม่ส่งมอบหรืออนุญาตให้ผู้อื่นใช้งานแทน และจะแจ้งผู้ดูแลระบบทราบทันทีหากสงสัยว่าบัญชีถูกเข้าถึงโดยไม่ได้รับอนุญาต
            </p>
          </section>

          <hr className="border-slate-200 dark:border-slate-700" />

          <section className="space-y-1.5">
            <h4 className="font-extrabold text-sm text-[#005C3B] dark:text-emerald-400 flex items-center gap-2">
              <i className="fa-solid fa-circle-check" />
              <span>ส่วนที่ 3: การยืนยันความยินยอม</span>
            </h4>
            <p>
              ระบบจะบันทึกหมายเลขเวอร์ชันข้อตกลง (เวอร์ชัน {version}) วัน-เวลาที่ท่านกดยินยอม
              และช่องทางที่ให้ความยินยอมไว้เป็นหลักฐานอิเล็กทรอนิกส์
              ท่านสามารถเปิดอ่านข้อตกลงนี้ย้อนหลังได้ตลอดเวลาที่เมนู <strong>ตั้งค่าความปลอดภัย</strong>
            </p>
          </section>
        </div>

        {!readOnly && (
          <div className="space-y-2">
            <label
              className={`flex items-start gap-2.5 p-3 rounded-xl border transition ${
                hasScrolledToBottom
                  ? 'border-emerald-300 dark:border-emerald-700 bg-emerald-50/70 dark:bg-emerald-950/30 cursor-pointer'
                  : 'border-slate-200 dark:border-slate-700 bg-slate-100/70 dark:bg-slate-800/40 opacity-60 cursor-not-allowed'
              }`}
            >
              <input
                type="checkbox"
                data-testid="legal-consent-checkbox"
                disabled={!hasScrolledToBottom || submitting}
                checked={agreed}
                onChange={(e) => setAgreed(e.target.checked)}
                className="mt-0.5 w-4 h-4 rounded border-slate-300 text-[#00744B] focus:ring-[#00744B] disabled:cursor-not-allowed"
              />
              <span className="text-xs font-bold text-slate-800 dark:text-slate-100">
                ข้าพเจ้าได้อ่านและยินยอมตามข้อตกลงข้างต้น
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
