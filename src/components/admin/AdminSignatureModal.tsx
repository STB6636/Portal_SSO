import { useEffect, useMemo, useState } from 'react';
import { ResponsiveModal } from '@/components/common/ResponsiveModal';
import { SignaturePadUploader } from '@/components/common/SignaturePadUploader';
import { buildPersonnelSubFolderName } from '@/services/driveStorageService';
import { personnelService } from '@/services/personnelService';
import { cleanDisplaySegment, formatOrgDisplay } from '@/lib/positionFormatter';
import { maskCid } from '@/lib/cidValidator';
import type { PersonnelDirectoryItem } from '@/types/domain.types';

export interface AdminSignatureModalProps {
  open: boolean;
  person: PersonnelDirectoryItem | null;
  onClose: () => void;
  onUpdated?: (nextSignatureUrl: string | null) => void | Promise<void>;
  zIndexClass?: string;
}

export function AdminSignatureModal({
  open,
  person,
  onClose,
  onUpdated,
  zIndexClass = 'z-[9995]',
}: AdminSignatureModalProps) {
  const [currentSigUrl, setCurrentSigUrl] = useState<string | null>(
    person?.signature_path ?? null
  );
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setCurrentSigUrl(person?.signature_path ?? null);
  }, [person?.id, person?.signature_path, open]);

  const subFolderName = useMemo(() => {
    if (!person) return undefined;
    const computed = buildPersonnelSubFolderName({
      prefixName: person.prefix_name,
      firstName: person.first_name,
      lastName: person.last_name,
      fullName: person.full_name,
      cid: person.cid,
    });
    return computed || person.full_name || undefined;
  }, [person]);

  if (!open || !person) return null;

  const hasSignature = Boolean(currentSigUrl?.trim());
  const positionText =
    cleanDisplaySegment(person.position_display) ||
    cleanDisplaySegment(person.position_name) ||
    '-';
  const orgText =
    formatOrgDisplay({
      officeName: person.office_name,
      departmentName: person.department_name,
      divisionName: person.division_name,
    }).full ||
    cleanDisplaySegment(person.bureau_name) ||
    '-';

  const handleUploaded = async (url: string) => {
    setSaving(true);
    try {
      await personnelService.updatePersonnelSignature(person.id, url);
      setCurrentSigUrl(url);
      try {
        await onUpdated?.(url);
      } catch {
        // Cache refresh error must not revert an already persisted signature
      }
    } finally {
      setSaving(false);
    }
  };

  const handleRemove = async () => {
    setSaving(true);
    try {
      await personnelService.updatePersonnelSignature(person.id, null);
      setCurrentSigUrl(null);
      try {
        await onUpdated?.(null);
      } catch {
        // Cache refresh error must not revert an already persisted deletion
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <ResponsiveModal
      open={open}
      onClose={saving ? undefined : onClose}
      title="จัดการลายเซ็นอิเล็กทรอนิกส์"
      subtitle="เพิ่ม แก้ไข หรือลบลายเซ็นบุคลากรสำหรับเอกสารราชการและเว็บแอปย่อย"
      icon="fa-signature"
      maxWidthClass="max-w-2xl"
      zIndexClass={zIndexClass}
      footer={
        <button
          type="button"
          onClick={onClose}
          disabled={saving}
          className="bma-btn-outline text-xs disabled:opacity-50"
        >
          ปิดหน้าต่าง
        </button>
      }
    >
      <div className="space-y-4">
        {/* Personnel Identity & Signature Status Header */}
        <div className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-800/50 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="min-w-0 space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <h4 className="font-extrabold text-sm sm:text-base text-slate-800 dark:text-white truncate">
                {person.full_name}
              </h4>
              {person.cid && (
                <span className="px-2 py-0.5 rounded-md bg-slate-200/80 dark:bg-slate-700 font-mono text-[10px] font-bold text-slate-600 dark:text-slate-300">
                  {maskCid(person.cid)}
                </span>
              )}
            </div>
            <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 truncate">
              {positionText}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
              <i className="fa-solid fa-building mr-1" />
              {orgText}
            </p>
          </div>

          <div className="shrink-0">
            {hasSignature ? (
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-extrabold bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                <i className="fa-solid fa-circle-check" />
                มีลายเซ็นแล้ว
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-extrabold bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
                <i className="fa-solid fa-circle-exclamation" />
                ยังไม่มีลายเซ็น
              </span>
            )}
          </div>
        </div>

        {/* Reusable Signature Uploader with Camera Capture & Confirm-on-Delete */}
        <SignaturePadUploader
          value={currentSigUrl}
          filePrefix={`sig_${person.id}`}
          subFolderName={subFolderName}
          signerName={person.full_name}
          deferDriveDelete={false}
          confirmBeforeRemove={true}
          onUploaded={handleUploaded}
          onRemove={handleRemove}
        />

        {/* Sync Info Footnote */}
        <div className="rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200/70 dark:border-emerald-800/60 px-3.5 py-2.5 text-[11px] text-emerald-800 dark:text-emerald-300 flex items-start gap-2">
          <i className="fa-solid fa-circle-info mt-0.5 shrink-0" />
          <span>
            การอัปโหลด แก้ไข หรือลบลายเซ็นในหน้าต่างนี้จะบันทึกลงฐานข้อมูลกลางและซิงก์ไปยังรายงาน ก.พ. ๗
            และเว็บแอปย่อยทั้งหมดในระบบ Portal SSO ทันที
          </span>
        </div>
      </div>
    </ResponsiveModal>
  );
}
