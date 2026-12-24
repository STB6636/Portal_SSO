import React, { useContext, useState } from 'react';
import { UNSAFE_NavigationContext } from 'react-router-dom';
import { useSettings } from '@/contexts/SettingsContext';
import { useScopedPermissions } from '@/hooks/useScopedPermissions';
import { useUiStore } from '@/stores/useUiStore';
import {
  DriveNotConfiguredError,
  deleteFromGoogleDrive,
  fetchDriveImageAsDataUrl,
  readFileAsDataUrl,
  uploadToGoogleDrive,
} from '@/services/driveStorageService';
import { showDriveNotConfiguredAlert } from '@/lib/confirmHelpers';
import { confirmDialog } from '@/stores/useConfirmStore';
import { sanitizeImageUrl } from '@/components/layout/SystemUpdateModal';
import { DriveImage } from '@/components/common/DriveImage';
import { SignatureCropModal } from '@/components/common/SignatureCropModal';

const CHECKERBOARD_STYLE: React.CSSProperties = {
  backgroundColor: '#f8fafc',
  backgroundImage:
    'linear-gradient(45deg, #e2e8f0 25%, transparent 25%), linear-gradient(-45deg, #e2e8f0 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #e2e8f0 75%), linear-gradient(-45deg, transparent 75%, #e2e8f0 75%)',
  backgroundSize: '16px 16px',
  backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0px',
};

function dataUrlToFile(dataUrl: string, fileName: string): File {
  const [header, base64Data] = dataUrl.split(',');
  if (!header || !base64Data) {
    throw new Error('Invalid image data URL');
  }
  const mimeMatch = header.match(/data:([^;]+);base64/i);
  const mimeType = mimeMatch?.[1] || 'image/png';
  const binary = atob(base64Data);
  if (binary.length === 0) {
    throw new Error('Empty image data');
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new File([bytes], fileName, { type: mimeType });
}

export function SignaturePadUploader({
  value,
  filePrefix = 'signature',
  subFolderName,
  signerName,
  deferDriveDelete = false,
  confirmBeforeRemove = false,
  onUploaded,
  onRemove,
}: {
  value?: string | null;
  filePrefix?: string;
  subFolderName?: string;
  signerName?: string;
  deferDriveDelete?: boolean;
  confirmBeforeRemove?: boolean;
  onUploaded: (url: string) => void | Promise<void>;
  onRemove?: () => void | Promise<void>;
}) {
  const [uploading, setUploading] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [loadingEdit, setLoadingEdit] = useState(false);
  const [pendingCropFile, setPendingCropFile] = useState<File | null>(null);
  const [pendingInitialRemoveWhiteBg, setPendingInitialRemoveWhiteBg] = useState(true);
  const { settings } = useSettings();
  const { isSuperAdmin } = useScopedPermissions();
  const showToast = useUiStore((s) => s.showToast);
  const navCtx = useContext(UNSAFE_NavigationContext);
  const navigate = (to: string) => navCtx?.navigator?.push(to);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const mimeType = (file.type || '').trim().toLowerCase();
    if (mimeType !== '' && !mimeType.startsWith('image/')) {
      showToast('รองรับเฉพาะไฟล์รูปภาพ PNG, JPG หรือ WebP เท่านั้น', 'error');
      return;
    }

    setPendingInitialRemoveWhiteBg(true);
    setPendingCropFile(file);
  };

  const handleEditCurrentSignature = async () => {
    const targetUrl = sanitizeImageUrl(value);
    if (!targetUrl || loadingEdit || uploading) return;
    setLoadingEdit(true);
    try {
      const dataUrl = await fetchDriveImageAsDataUrl({
        fileUrlOrId: targetUrl,
        category: 'signature',
        settings,
      });
      if (!dataUrl) {
        showToast('ไม่สามารถโหลดรูปลายเซ็นเดิมเพื่อแก้ไขได้ กรุณาลองใหม่หรือเลือกไฟล์ใหม่', 'error');
        return;
      }
      const editFile = dataUrlToFile(dataUrl, 'signature-edit.png');
      setPendingInitialRemoveWhiteBg(false);
      setPendingCropFile(editFile);
    } catch {
      showToast('ไม่สามารถโหลดรูปลายเซ็นเดิมเพื่อแก้ไขได้ กรุณาลองใหม่หรือเลือกไฟล์ใหม่', 'error');
    } finally {
      setLoadingEdit(false);
    }
  };

  const handleCropConfirm = async (processedFile: File) => {
    setUploading(true);
    let uploadedUrl: string | null = null;
    try {
      const oldUrl = value;
      const dataUrl = await readFileAsDataUrl(processedFile);
      const res = await uploadToGoogleDrive({
        base64DataUrl: dataUrl,
        mimeType: 'image/png',
        fileName: `${filePrefix}_${Date.now()}.png`,
        category: 'signature',
        settings,
        subFolderName,
      });
      uploadedUrl = res.url;
      await onUploaded(res.url);
      if (!deferDriveDelete && oldUrl && oldUrl !== res.url) {
        void deleteFromGoogleDrive({
          fileUrlOrId: oldUrl,
          category: 'signature',
          settings,
        });
      }
      setPendingCropFile(null);
      if (res.sharingWarning) {
        showToast(res.sharingWarning, 'warning');
      } else {
        showToast('อัปโหลดไฟล์ลายเซ็นไปยัง Google Drive สำเร็จ', 'success');
      }
    } catch (err) {
      if (uploadedUrl) {
        void deleteFromGoogleDrive({
          fileUrlOrId: uploadedUrl,
          category: 'signature',
          settings,
        });
      }
      if (err instanceof DriveNotConfiguredError) {
        await showDriveNotConfiguredAlert(err.missingLabel, isSuperAdmin, () => navigate('/settings/system?tab=gdrive'));
      } else {
        showToast(err instanceof Error ? err.message : 'อัปโหลดลายเซ็นไม่สำเร็จ', 'error');
      }
    } finally {
      setUploading(false);
    }
  };

  const handleRemoveClick = async () => {
    if (!onRemove || removing) return;
    if (confirmBeforeRemove) {
      const ok = await confirmDialog({
        variant: 'danger',
        icon: 'fa-solid fa-trash-can',
        title: 'ยืนยันการลบลายเซ็น',
        message: signerName
          ? `ต้องการลบลายเซ็นของ ${signerName} ออกจากระบบและ Google Drive ใช่หรือไม่?`
          : 'ต้องการลบลายเซ็นนี้ออกจากระบบและ Google Drive ใช่หรือไม่?',
        confirmText: 'ลบลายเซ็น',
        cancelText: 'ยกเลิก',
      });
      if (!ok) return;
    }
    setRemoving(true);
    try {
      const oldUrl = value;
      await onRemove();
      if (!deferDriveDelete && oldUrl) {
        void deleteFromGoogleDrive({
          fileUrlOrId: oldUrl,
          category: 'signature',
          settings,
        });
      }
      showToast('ลบลายเซ็นเรียบร้อยแล้ว', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'ลบลายเซ็นไม่สำเร็จ', 'error');
    } finally {
      setRemoving(false);
    }
  };

  const currentUrl = sanitizeImageUrl(value);
  const isBusy = uploading || removing || loadingEdit;

  return (
    <div className="space-y-3">
      {currentUrl ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden bg-white dark:bg-slate-900">
          <div
            style={CHECKERBOARD_STYLE}
            className="p-5 flex items-center justify-center min-h-[120px] border-b border-slate-200 dark:border-slate-700"
          >
            <DriveImage
              src={currentUrl}
              alt="ลายเซ็นปัจจุบัน"
              category="signature"
              className="max-h-24 max-w-full object-contain drop-shadow-sm"
              fallback={
                <span className="text-xs text-slate-400">
                  <i className="fa-solid fa-signature mr-1.5" />
                  กำลังโหลดภาพลายเซ็น...
                </span>
              }
            />
          </div>
          <div className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 bg-slate-50/70 dark:bg-slate-900/80">
            <span className="text-xs font-bold text-emerald-700 dark:text-emerald-300 inline-flex items-center gap-1.5">
              <i className="fa-brands fa-google-drive" />
              บันทึกลายเซ็นบน Google Drive แล้ว
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <a
                href={currentUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition inline-flex items-center gap-1.5"
              >
                <i className="fa-solid fa-up-right-from-square text-[11px]" />
                ดูภาพเต็ม
              </a>
              <button
                type="button"
                onClick={() => void handleEditCurrentSignature()}
                disabled={loadingEdit || uploading || removing}
                className="px-2.5 py-1.5 rounded-lg border border-emerald-300 dark:border-emerald-700 bg-emerald-50/70 dark:bg-emerald-950/30 text-xs font-bold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 transition disabled:opacity-50 inline-flex items-center gap-1.5"
              >
                <i className={`fa-solid ${loadingEdit ? 'fa-spinner fa-spin' : 'fa-sliders'} text-[11px]`} />
                {loadingEdit ? 'กำลังโหลด...' : 'แก้ไขลายเซ็น'}
              </button>
              <label
                className={`px-3 py-1.5 rounded-lg bg-[#00744B] hover:bg-[#005B2E] text-white text-xs font-bold transition inline-flex items-center gap-1.5 ${
                  isBusy ? 'opacity-50 pointer-events-none' : 'cursor-pointer'
                }`}
              >
                <i className={`fa-solid ${uploading ? 'fa-spinner fa-spin' : 'fa-upload'}`} />
                {uploading ? 'กำลังอัปโหลด...' : 'เปลี่ยนรูปลายเซ็น'}
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  disabled={isBusy}
                  onChange={handleFileChange}
                  className="hidden"
                />
              </label>
              <label
                className={`px-2.5 py-1.5 rounded-lg border border-sky-300 dark:border-sky-700 bg-sky-50/70 dark:bg-sky-950/30 text-xs font-bold text-sky-700 dark:text-sky-300 hover:bg-sky-100 dark:hover:bg-sky-900/50 transition inline-flex items-center gap-1.5 ${
                  isBusy ? 'opacity-50 pointer-events-none' : 'cursor-pointer'
                }`}
              >
                <i className="fa-solid fa-camera text-[11px]" />
                ถ่ายรูปใหม่
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  disabled={isBusy}
                  onChange={handleFileChange}
                  className="hidden"
                />
              </label>
              {onRemove && (
                <button
                  type="button"
                  onClick={handleRemoveClick}
                  disabled={isBusy}
                  className="px-2.5 py-1.5 rounded-lg border border-rose-200 dark:border-rose-800 text-xs font-bold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition disabled:opacity-50 inline-flex items-center gap-1.5"
                >
                  <i className={`fa-solid ${removing ? 'fa-spinner fa-spin' : 'fa-trash'}`} />
                  ลบลายเซ็น
                </button>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="flex flex-col items-center justify-center gap-3 p-6 rounded-xl border-2 border-dashed border-emerald-300 dark:border-emerald-800 bg-emerald-50/40 dark:bg-emerald-950/20 transition text-center">
          <div className="w-12 h-12 rounded-2xl bg-emerald-100 dark:bg-emerald-900/60 text-[#00744B] dark:text-emerald-300 flex items-center justify-center text-xl">
            <i className={`fa-solid ${uploading ? 'fa-spinner fa-spin' : 'fa-cloud-arrow-up'}`} />
          </div>
          <div className="space-y-0.5">
            <div className="text-sm font-extrabold text-slate-800 dark:text-white">
              {uploading ? 'กำลังอัปโหลดไฟล์ลายเซ็นไปยัง Google Drive...' : 'อัปโหลดหรือถ่ายรูปลายเซ็นอิเล็กทรอนิกส์'}
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400">
              รองรับไฟล์ PNG (แนะนำพื้นใส), JPG หรือ WebP หรือถ่ายรูปลายเซ็นบนกระดาษขาวด้วยกล้อง
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
            <label
              className={`px-4 py-2 rounded-xl bg-[#00744B] hover:bg-[#005B2E] text-white text-xs font-extrabold transition shadow-xs inline-flex items-center gap-1.5 ${
                isBusy ? 'opacity-50 pointer-events-none' : 'cursor-pointer'
              }`}
            >
              <i className={`fa-solid ${uploading ? 'fa-spinner fa-spin' : 'fa-upload'}`} />
              เลือกไฟล์รูปลายเซ็น
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                disabled={isBusy}
                onChange={handleFileChange}
                className="hidden"
              />
            </label>
            <label
              className={`px-4 py-2 rounded-xl border border-sky-300 dark:border-sky-700 bg-white dark:bg-slate-900 hover:bg-sky-50 dark:hover:bg-sky-950/40 text-sky-700 dark:text-sky-300 text-xs font-extrabold transition shadow-xs inline-flex items-center gap-1.5 ${
                isBusy ? 'opacity-50 pointer-events-none' : 'cursor-pointer'
              }`}
            >
              <i className="fa-solid fa-camera" />
              ถ่ายรูปลายเซ็น (กล้อง)
              <input
                type="file"
                accept="image/*"
                capture="environment"
                disabled={isBusy}
                onChange={handleFileChange}
                className="hidden"
              />
            </label>
          </div>
        </div>
      )}
      <SignatureCropModal
        open={Boolean(pendingCropFile)}
        file={pendingCropFile}
        signerName={signerName}
        initialRemoveWhiteBg={pendingInitialRemoveWhiteBg}
        onCancel={() => setPendingCropFile(null)}
        onConfirm={handleCropConfirm}
      />
    </div>
  );
}
