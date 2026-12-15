import React, { useEffect, useRef, useState } from 'react';
import { ResponsiveModal } from '@/components/common/ResponsiveModal';
import {
  DEFAULT_SIGNATURE_ENHANCE_OPTIONS,
  DEFAULT_SIGNATURE_TRANSFORM,
  KP7_PREVIEW_SCALE,
  KP7_SIGNATURE_BOX_HEIGHT,
  KP7_SIGNATURE_BOX_WIDTH,
  SIGNATURE_BASELINE_RATIO,
  SIGNATURE_EXPORT_HEIGHT,
  SIGNATURE_EXPORT_WIDTH,
  type SignatureBoldness,
  type SignatureEnhanceOptions,
  type SignatureInkColorMode,
  type SignatureTransform,
  exportSignaturePngFile,
  renderProcessedSignatureCanvas,
} from '@/utils/signatureImageProcessor';

export interface SignatureCropModalProps {
  open: boolean;
  file: File | null;
  signerName?: string;
  initialRemoveWhiteBg?: boolean;
  onCancel: () => void;
  onConfirm: (processedFile: File) => void | Promise<void>;
}

const CHECKERBOARD_STYLE: React.CSSProperties = {
  backgroundColor: '#f8fafc',
  backgroundImage:
    'linear-gradient(45deg, #e2e8f0 25%, transparent 25%), linear-gradient(-45deg, #e2e8f0 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #e2e8f0 75%), linear-gradient(-45deg, transparent 75%, #e2e8f0 75%)',
  backgroundSize: '16px 16px',
  backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0px',
};

const PREVIEW_W = 600;
const PREVIEW_H = 300;
const KP7_PREVIEW_W = Math.round(KP7_SIGNATURE_BOX_WIDTH * KP7_PREVIEW_SCALE); // 153 px
const KP7_PREVIEW_H = Math.round(KP7_SIGNATURE_BOX_HEIGHT * KP7_PREVIEW_SCALE); // 77 px

const BOLDNESS_OPTIONS: { value: SignatureBoldness; label: string }[] = [
  { value: 0, label: 'ปกติ' },
  { value: 1, label: 'หนาขึ้น' },
  { value: 2, label: 'หนามาก' },
];

const COLOR_MODE_OPTIONS: { value: SignatureInkColorMode; label: string; dotClass: string }[] = [
  { value: 'original', label: 'สีปากกาจริง', dotClass: 'bg-gradient-to-tr from-sky-500 to-indigo-600' },
  { value: 'official_blue', label: 'น้ำเงินราชการ', dotClass: 'bg-[#1A3E8C]' },
  { value: 'deep_black', label: 'ดำเข้ม', dotClass: 'bg-[#111827]' },
];

export function SignatureCropModal({
  open,
  file,
  signerName,
  initialRemoveWhiteBg = true,
  onCancel,
  onConfirm,
}: SignatureCropModalProps) {
  const [loadedImg, setLoadedImg] = useState<HTMLImageElement | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [transform, setTransform] = useState<SignatureTransform>(DEFAULT_SIGNATURE_TRANSFORM);
  const [baseRotationDeg, setBaseRotationDeg] = useState(0);
  const [fineRotationDeg, setFineRotationDeg] = useState(0);
  const [options, setOptions] = useState<SignatureEnhanceOptions>(() => ({
    ...DEFAULT_SIGNATURE_ENHANCE_OPTIONS,
    removeWhiteBg: initialRemoveWhiteBg,
  }));
  const [previewDataUrl, setPreviewDataUrl] = useState<string>('');
  const [confirming, setConfirming] = useState(false);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origOffsetX: number;
    origOffsetY: number;
  } | null>(null);

  const effectiveTransform: SignatureTransform = {
    ...transform,
    rotationDeg: baseRotationDeg + fineRotationDeg,
  };

  // Load selected file into HTMLImageElement
  useEffect(() => {
    if (!open || !file) {
      setLoadedImg(null);
      setLoadError(null);
      setPreviewDataUrl('');
      return;
    }

    let cancelled = false;
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      setLoadedImg(img);
      setLoadError(null);
      setTransform(DEFAULT_SIGNATURE_TRANSFORM);
      setBaseRotationDeg(0);
      setFineRotationDeg(0);
      setOptions({
        ...DEFAULT_SIGNATURE_ENHANCE_OPTIONS,
        removeWhiteBg: initialRemoveWhiteBg,
      });
    };
    img.onerror = () => {
      if (cancelled) return;
      setLoadedImg(null);
      setLoadError('ไม่สามารถอ่านไฟล์รูปภาพลายเซ็นได้ กรุณาเลือกไฟล์ใหม่อีกครั้ง');
    };
    img.src = objectUrl;

    return () => {
      cancelled = true;
      URL.revokeObjectURL(objectUrl);
    };
  }, [open, file, initialRemoveWhiteBg]);

  // Re-render live preview canvas & data URL whenever image, transform, or enhancement options change
  useEffect(() => {
    if (!open || !loadedImg || !canvasRef.current) return;

    const rafId = window.requestAnimationFrame(() => {
      const processed = renderProcessedSignatureCanvas(
        loadedImg,
        PREVIEW_W,
        PREVIEW_H,
        effectiveTransform,
        options
      );
      const target = canvasRef.current;
      if (!target) return;
      const ctx = target.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, PREVIEW_W, PREVIEW_H);
        ctx.drawImage(processed, 0, 0);
      }
      try {
        setPreviewDataUrl(processed.toDataURL('image/png'));
      } catch {
        // ignore dataURL errors
      }
    });

    return () => window.cancelAnimationFrame(rafId);
  }, [
    open,
    loadedImg,
    transform.offsetX,
    transform.offsetY,
    transform.zoom,
    baseRotationDeg,
    fineRotationDeg,
    options.removeWhiteBg,
    options.bgThreshold,
    options.inkContrast,
    options.boldness,
    options.colorMode,
  ]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!loadedImg) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStateRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origOffsetX: transform.offsetX,
      origOffsetY: transform.offsetY,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const rect = viewportRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return;

    const dxExport = ((e.clientX - drag.startX) / rect.width) * SIGNATURE_EXPORT_WIDTH;
    const dyExport = ((e.clientY - drag.startY) / rect.height) * SIGNATURE_EXPORT_HEIGHT;

    setTransform((prev) => ({
      ...prev,
      offsetX: Math.round(drag.origOffsetX + dxExport),
      offsetY: Math.round(drag.origOffsetY + dyExport),
    }));
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragStateRef.current?.pointerId === e.pointerId) {
      dragStateRef.current = null;
    }
  };

  // Non-passive native wheel listener so zoom does not scroll the modal or trigger passive warnings
  useEffect(() => {
    const el = viewportRef.current;
    if (!open || !loadedImg || !el) return;

    const onNativeWheel = (e: WheelEvent) => {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.1 : -0.1;
      setTransform((prev) => ({
        ...prev,
        zoom: Math.max(0.5, Math.min(3.5, Math.round((prev.zoom + delta) * 100) / 100)),
      }));
    };

    el.addEventListener('wheel', onNativeWheel, { passive: false });
    return () => el.removeEventListener('wheel', onNativeWheel);
  }, [open, loadedImg]);

  const handleReset = () => {
    setTransform(DEFAULT_SIGNATURE_TRANSFORM);
    setBaseRotationDeg(0);
    setFineRotationDeg(0);
    setOptions({
      ...DEFAULT_SIGNATURE_ENHANCE_OPTIONS,
      removeWhiteBg: initialRemoveWhiteBg,
    });
  };

  const handleConfirmClick = async () => {
    if (!loadedImg || confirming) return;
    setConfirming(true);
    setLoadError(null);
    try {
      const processedFile = await exportSignaturePngFile(
        loadedImg,
        effectiveTransform,
        options,
        file?.name || 'signature.png'
      );
      await onConfirm(processedFile);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'ไม่สามารถประมวลผลไฟล์ลายเซ็นได้');
    } finally {
      setConfirming(false);
    }
  };

  const displaySignerName = signerName?.trim() || 'ชื่อ - นามสกุล';

  return (
    <ResponsiveModal
      open={open}
      onClose={confirming ? undefined : onCancel}
      title="ปรับแต่งและจัดวางลายเซ็น (มาตรฐาน 2:1)"
      subtitle="จัดตำแหน่งลายเซ็นให้พอดีกับเส้นประฐานลายเซ็น (72%) และปรับความคมชัดหมึกก่อนอัปโหลด"
      icon="fa-signature"
      maxWidthClass="max-w-4xl"
      zIndexClass="z-[9999]"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={handleReset}
            disabled={confirming || !loadedImg}
            className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition disabled:opacity-50 inline-flex items-center gap-1.5"
          >
            <i className="fa-solid fa-rotate-left" />
            รีเซ็ตค่าเริ่มต้น
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onCancel}
              disabled={confirming}
              className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition disabled:opacity-50"
            >
              ยกเลิก
            </button>
            <button
              type="button"
              onClick={handleConfirmClick}
              disabled={confirming || !loadedImg}
              className="px-4 py-2 rounded-xl bg-[#00744B] hover:bg-[#005B2E] text-white text-xs font-bold transition disabled:opacity-50 inline-flex items-center gap-2 shadow-sm"
            >
              <i className={`fa-solid ${confirming ? 'fa-spinner fa-spin' : 'fa-cloud-arrow-up'}`} />
              {confirming ? 'กำลังประมวลผลและอัปโหลด...' : 'ยืนยันและอัปโหลด'}
            </button>
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        {loadError && (
          <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300">
            <i className="fa-solid fa-triangle-exclamation mr-1.5" />
            {loadError}
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Left: Interactive 2:1 Crop Viewport */}
          <div className="lg:col-span-7 space-y-3">
            <div className="flex items-center justify-between text-xs">
              <span className="font-bold text-slate-700 dark:text-slate-200">
                <i className="fa-solid fa-crop-simple text-emerald-600 mr-1.5" />
                กรอบลายเซ็นมาตรฐาน 2:1 (900 × 450 px)
              </span>
              <span className="text-[11px] text-slate-500">
                ลากเพื่อเลื่อน • เลื่อนลูกกลิ้งเพื่อซูม
              </span>
            </div>

            <div
              ref={viewportRef}
              style={CHECKERBOARD_STYLE}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              className="relative w-full aspect-[2/1] rounded-xl border-2 border-emerald-500/70 dark:border-emerald-600/70 overflow-hidden cursor-grab active:cursor-grabbing touch-none select-none shadow-inner"
            >
              <canvas
                ref={canvasRef}
                width={PREVIEW_W}
                height={PREVIEW_H}
                className="w-full h-full block pointer-events-none"
              />

              {/* Subtle 72% Y Baseline Guide */}
              <div
                style={{ top: `${SIGNATURE_BASELINE_RATIO * 100}%` }}
                className="absolute inset-x-0 border-t-2 border-dashed border-emerald-600/60 pointer-events-none flex justify-end pr-2"
              >
                <span className="-mt-5 px-1.5 py-0.5 rounded bg-emerald-700/80 text-white text-[10px] font-medium">
                  แนวเส้น &quot;ลงชื่อ .......&quot; (72%)
                </span>
              </div>
            </div>

            {/* Zoom & Rotation Controls */}
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-2.5">
              <div className="flex items-center gap-3">
                <span className="text-xs font-bold text-slate-600 dark:text-slate-300 w-20 shrink-0">
                  ซูม ({Math.round(transform.zoom * 100)}%)
                </span>
                <input
                  type="range"
                  min={50}
                  max={350}
                  step={5}
                  value={Math.round(transform.zoom * 100)}
                  onChange={(e) =>
                    setTransform((prev) => ({ ...prev, zoom: Number(e.target.value) / 100 }))
                  }
                  className="flex-1 accent-[#00744B]"
                />
              </div>

              <div className="flex items-center gap-3">
                <span className="text-xs font-bold text-slate-600 dark:text-slate-300 w-20 shrink-0">
                  หมุน ({effectiveTransform.rotationDeg}°)
                </span>
                <input
                  type="range"
                  min={-15}
                  max={15}
                  step={1}
                  value={fineRotationDeg}
                  onChange={(e) => setFineRotationDeg(Number(e.target.value))}
                  className="flex-1 accent-[#00744B]"
                />
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => setBaseRotationDeg((d) => d - 90)}
                    title="หมุนซ้าย 90°"
                    className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-600 text-[11px] font-bold text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-700 transition"
                  >
                    -90°
                  </button>
                  <button
                    type="button"
                    onClick={() => setBaseRotationDeg((d) => d + 90)}
                    title="หมุนขวา 90°"
                    className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-600 text-[11px] font-bold text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-700 transition"
                  >
                    +90°
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Right: Ink Enhancement Controls */}
          <div className="lg:col-span-5 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-3.5">
            <div className="text-xs font-extrabold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
              <i className="fa-solid fa-wand-magic-sparkles text-emerald-600" />
              ปรับแต่งความคมชัดหมึกและพื้นหลัง
            </div>

            {/* White Background Removal Toggle */}
            <div className="space-y-2">
              <label className="flex items-center justify-between gap-2 cursor-pointer">
                <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
                  ตัดพื้นหลังสีขาวออกอัตโนมัติ (โปร่งใส)
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={options.removeWhiteBg}
                  onClick={() =>
                    setOptions((prev) => ({ ...prev, removeWhiteBg: !prev.removeWhiteBg }))
                  }
                  className={`relative inline-flex h-5 w-9 shrink-0 rounded-full transition-colors ${
                    options.removeWhiteBg ? 'bg-[#00744B]' : 'bg-slate-300 dark:bg-slate-600'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform mt-0.5 ${
                      options.removeWhiteBg ? 'translate-x-4.5' : 'translate-x-0.5'
                    }`}
                  />
                </button>
              </label>

              {options.removeWhiteBg && (
                <div className="flex items-center gap-2.5 pl-1">
                  <span className="text-[11px] text-slate-500 w-24 shrink-0">
                    ระดับตัดพื้น ({options.bgThreshold})
                  </span>
                  <input
                    type="range"
                    min={130}
                    max={250}
                    step={1}
                    value={options.bgThreshold}
                    onChange={(e) =>
                      setOptions((prev) => ({ ...prev, bgThreshold: Number(e.target.value) }))
                    }
                    className="flex-1 accent-[#00744B]"
                  />
                </div>
              )}
            </div>

            {/* Ink Contrast Slider */}
            <div className="space-y-1">
              <div className="flex items-center justify-between text-xs">
                <span className="font-bold text-slate-700 dark:text-slate-200">ความเข้มหมึก</span>
                <span className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400">
                  {options.inkContrast}%
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={options.inkContrast}
                onChange={(e) =>
                  setOptions((prev) => ({ ...prev, inkContrast: Number(e.target.value) }))
                }
                className="w-full accent-[#00744B]"
              />
            </div>

            {/* Boldness Segmented Buttons */}
            <div className="space-y-1.5">
              <div className="text-xs font-bold text-slate-700 dark:text-slate-200">ความหนาเส้น</div>
              <div className="grid grid-cols-3 gap-1.5">
                {BOLDNESS_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setOptions((prev) => ({ ...prev, boldness: opt.value }))}
                    className={`py-1.5 px-2 rounded-lg text-xs font-bold border transition ${
                      options.boldness === opt.value
                        ? 'bg-[#00744B] text-white border-[#00744B] shadow-xs'
                        : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Color Mode Segmented Buttons */}
            <div className="space-y-1.5">
              <div className="text-xs font-bold text-slate-700 dark:text-slate-200">สีปากกา</div>
              <div className="grid grid-cols-3 gap-1.5">
                {COLOR_MODE_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setOptions((prev) => ({ ...prev, colorMode: opt.value }))}
                    className={`py-1.5 px-2 rounded-lg text-[11px] font-bold border transition flex items-center justify-center gap-1.5 ${
                      options.colorMode === opt.value
                        ? 'bg-[#00744B] text-white border-[#00744B] shadow-xs'
                        : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <span className={`w-2.5 h-2.5 rounded-full shrink-0 border border-white/60 ${opt.dotClass}`} />
                    <span className="truncate">{opt.label}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Real-Time Document Preview (2 Side-by-Side White Paper Cards) */}
        <div className="space-y-2">
          <div className="text-xs font-extrabold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
            <i className="fa-solid fa-file-lines text-emerald-600" />
            ตัวอย่างการแสดงผลจริงบนเอกสารราชการ (อัปเดตทันที)
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* Card 1: Official Document / Car System */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white text-slate-900 p-4 shadow-xs">
              <div className="text-[11px] font-bold text-slate-500 mb-3 pb-1.5 border-b border-slate-100">
                ตัวอย่างบนชื่อจริง (หนังสือราชการ / ระบบรถส่วนกลาง)
              </div>
              <div
                className="flex flex-col items-center justify-center py-2 text-center"
                style={{ fontFamily: "'Sarabun', sans-serif" }}
              >
                <div
                  className="relative flex items-center justify-center"
                  style={{ width: `${KP7_PREVIEW_W}px`, height: `${KP7_PREVIEW_H}px` }}
                >
                  {previewDataUrl && (
                    <img
                      src={previewDataUrl}
                      alt="ตัวอย่างลายเซ็นบนหนังสือราชการ"
                      style={{ width: `${KP7_PREVIEW_W}px`, height: `${KP7_PREVIEW_H}px` }}
                      className="object-contain"
                    />
                  )}
                </div>
                <div className="text-[14px] text-slate-800 -mt-1.5">({displaySignerName})</div>
              </div>
            </div>

            {/* Card 2: KP7 Form (Exact 1:3 WYSIWYG Mirror of kp7CanvasRenderer.ts) */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white text-slate-900 p-4 shadow-xs">
              <div className="text-[11px] font-bold text-slate-500 mb-3 pb-1.5 border-b border-slate-100">
                ตัวอย่างบนแบบฟอร์ม ก.พ. ๗
              </div>
              <div
                className="flex flex-col items-center justify-center py-1 text-center"
                style={{ fontFamily: "'Sarabun', sans-serif" }}
              >
                <div className="text-[13px] text-slate-800 leading-tight mb-1">
                  ขอรับรองว่าข้อมูลที่ข้าพเจ้ากรอกเป็นความจริงทุกประการ
                </div>
                <div
                  className="relative w-64 flex items-end justify-center"
                  style={{ height: `${Math.round(KP7_PREVIEW_H * SIGNATURE_BASELINE_RATIO) + 8}px` }}
                >
                  {previewDataUrl && (
                    <img
                      src={previewDataUrl}
                      alt="ตัวอย่างลายเซ็นบนแบบฟอร์ม ก.พ. ๗"
                      style={{
                        width: `${KP7_PREVIEW_W}px`,
                        height: `${KP7_PREVIEW_H}px`,
                        bottom: `${Math.round((1 - SIGNATURE_BASELINE_RATIO) * -KP7_PREVIEW_H)}px`,
                      }}
                      className="absolute left-[54%] -translate-x-1/2 object-contain pointer-events-none"
                    />
                  )}
                  <div className="text-[14px] text-slate-800 whitespace-nowrap leading-none">
                    ลงชื่อ ............................................
                  </div>
                </div>
                <div className="text-[14px] text-slate-800 mt-6 leading-none">เจ้าของประวัติ</div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </ResponsiveModal>
  );
}
