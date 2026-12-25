import React, { useEffect, useRef, useState } from 'react';
import { ResponsiveModal } from '@/components/common/ResponsiveModal';
import {
  DEFAULT_SIGNATURE_TRANSFORM,
  KP7_PREVIEW_SCALE,
  KP7_SIGNATURE_BOX_HEIGHT,
  KP7_SIGNATURE_BOX_WIDTH,
  SIGNATURE_BASELINE_RATIO,
  SIGNATURE_EXPORT_HEIGHT,
  SIGNATURE_EXPORT_WIDTH,
  type SignatureBoldness,
  type SignatureEnhanceOptions,
  type SignatureEraserStroke,
  type SignatureInkColorMode,
  type SignatureScanPreset,
  type SignatureTransform,
  computeAutoFitSignatureTransform,
  exportSignaturePngFile,
  getPresetEnhanceOptions,
  renderOriginalSignatureCanvas,
  renderProcessedSignatureCanvas,
} from '@/utils/signatureImageProcessor';

export interface SignatureCropModalProps {
  open: boolean;
  file: File | null;
  signerName?: string;
  signerPosition?: string;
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

const PRESET_OPTIONS: {
  value: SignatureScanPreset;
  label: string;
  sublabel: string;
  icon: string;
}[] = [
  {
    value: 'camscanner_auto',
    label: 'สแกนไร้เงาอัตโนมัติ (CamScanner)',
    sublabel: 'ลบเงา + ตัดขอบโต๊ะ + สีปากกาจริง',
    icon: 'fa-wand-magic-sparkles',
  },
  {
    value: 'document_bw',
    label: 'ขาว-ดำคมชัด (เอกสาร)',
    sublabel: 'ลบเงา + หมึกดำเข้มคมชัด',
    icon: 'fa-file-contract',
  },
  {
    value: 'original_clean',
    label: 'ต้นฉบับ (PNG เดิม)',
    sublabel: 'คงภาพเดิม ไม่ลบเงา/ไม่ตัดขอบ',
    icon: 'fa-image',
  },
];

const ERASER_SIZES: { value: number; label: string }[] = [
  { value: 10, label: 'เล็ก' },
  { value: 20, label: 'กลาง' },
  { value: 34, label: 'ใหญ่' },
];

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

function clamp(val: number, min: number, max: number): number {
  return val < min ? min : val > max ? max : val;
}

export function SignatureCropModal({
  open,
  file,
  signerName,
  signerPosition,
  initialRemoveWhiteBg = true,
  onCancel,
  onConfirm,
}: SignatureCropModalProps) {
  const [loadedImg, setLoadedImg] = useState<HTMLImageElement | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [transform, setTransform] = useState<SignatureTransform>(DEFAULT_SIGNATURE_TRANSFORM);
  const [baseRotationDeg, setBaseRotationDeg] = useState(0);
  const [fineRotationDeg, setFineRotationDeg] = useState(0);
  const [activePreset, setActivePreset] = useState<SignatureScanPreset | null>(
    initialRemoveWhiteBg ? 'camscanner_auto' : null
  );
  const [options, setOptions] = useState<SignatureEnhanceOptions>(() => ({
    ...getPresetEnhanceOptions('camscanner_auto'),
    removeWhiteBg: initialRemoveWhiteBg,
  }));
  const [isVerticalSignature, setIsVerticalSignature] = useState(false);
  const [detectedAngleDeg, setDetectedAngleDeg] = useState(0);
  const [showOriginal, setShowOriginal] = useState(false);
  const [canvasMode, setCanvasMode] = useState<'move' | 'eraser'>('move');
  const [eraserRadius, setEraserRadius] = useState<number>(20);
  const [eraserStrokes, setEraserStrokes] = useState<SignatureEraserStroke[]>([]);
  const [previewTab, setPreviewTab] = useState<'kp7' | 'form3'>('kp7');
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
  const erasingPointerRef = useRef<number | null>(null);

  const effectiveTransform: SignatureTransform = {
    ...transform,
    rotationDeg: Math.round((baseRotationDeg + fineRotationDeg) * 10) / 10,
  };

  const applyAutoFit = (img: HTMLImageElement, opts: SignatureEnhanceOptions) => {
    const autoFit = computeAutoFitSignatureTransform(img, opts, true);
    const clampedFine = clamp(autoFit.detectedAngleDeg, -18, 18);
    setTransform({
      offsetX: autoFit.transform.offsetX,
      offsetY: autoFit.transform.offsetY,
      zoom: autoFit.transform.zoom,
      rotationDeg: 0,
    });
    setBaseRotationDeg(0);
    setFineRotationDeg(clampedFine);
    setIsVerticalSignature(autoFit.isVerticalSignature);
    setDetectedAngleDeg(clampedFine);
    setEraserStrokes([]);
  };

  // Load selected file into HTMLImageElement & run automatic Auto-Fit + Auto-Deskew
  useEffect(() => {
    if (!open || !file) {
      setLoadedImg(null);
      setLoadError(null);
      setPreviewDataUrl('');
      setIsVerticalSignature(false);
      setDetectedAngleDeg(0);
      setShowOriginal(false);
      setCanvasMode('move');
      setEraserStrokes([]);
      return;
    }

    let cancelled = false;
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      const nextOptions: SignatureEnhanceOptions = {
        ...getPresetEnhanceOptions('camscanner_auto'),
        removeWhiteBg: initialRemoveWhiteBg,
      };
      setLoadedImg(img);
      setLoadError(null);
      setActivePreset(initialRemoveWhiteBg ? 'camscanner_auto' : null);
      setOptions(nextOptions);
      setShowOriginal(false);
      setCanvasMode('move');
      applyAutoFit(img, nextOptions);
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

  // Re-render live preview canvas & data URL whenever image, transform, enhancement options, eraser strokes, or compare toggle change
  useEffect(() => {
    if (!open || !loadedImg || !canvasRef.current) return;

    const rafId = window.requestAnimationFrame(() => {
      const processed = renderProcessedSignatureCanvas(
        loadedImg,
        PREVIEW_W,
        PREVIEW_H,
        effectiveTransform,
        options,
        eraserStrokes
      );
      const displayCanvas = showOriginal
        ? renderOriginalSignatureCanvas(loadedImg, PREVIEW_W, PREVIEW_H, effectiveTransform)
        : processed;

      const target = canvasRef.current;
      if (!target) return;
      const ctx = target.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, PREVIEW_W, PREVIEW_H);
        ctx.drawImage(displayCanvas, 0, 0);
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
    options.shadowRemoval,
    options.shadowStrength,
    options.autoThreshold,
    options.isolateSignature,
    options.despeckle,
    eraserStrokes,
    showOriginal,
  ]);

  const mapClientToExportCoords = (clientX: number, clientY: number) => {
    const rect = viewportRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return null;
    const x = clamp(((clientX - rect.left) / rect.width) * SIGNATURE_EXPORT_WIDTH, 0, SIGNATURE_EXPORT_WIDTH);
    const y = clamp(((clientY - rect.top) / rect.height) * SIGNATURE_EXPORT_HEIGHT, 0, SIGNATURE_EXPORT_HEIGHT);
    return { x, y };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!loadedImg) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);

    if (canvasMode === 'eraser' && !showOriginal) {
      const pt = mapClientToExportCoords(e.clientX, e.clientY);
      if (!pt) return;
      erasingPointerRef.current = e.pointerId;
      setEraserStrokes((prev) => [...prev, { radius: eraserRadius, points: [pt] }]);
      return;
    }

    dragStateRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origOffsetX: transform.offsetX,
      origOffsetY: transform.offsetY,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (erasingPointerRef.current === e.pointerId) {
      const pt = mapClientToExportCoords(e.clientX, e.clientY);
      if (!pt) return;
      setEraserStrokes((prev) => {
        if (prev.length === 0) return prev;
        const last = prev[prev.length - 1];
        const prevPt = last.points[last.points.length - 1];
        if (prevPt && Math.hypot(pt.x - prevPt.x, pt.y - prevPt.y) < 2) {
          return prev;
        }
        const updatedLast: SignatureEraserStroke = {
          ...last,
          points: [...last.points, pt],
        };
        return [...prev.slice(0, -1), updatedLast];
      });
      return;
    }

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
    if (erasingPointerRef.current === e.pointerId) {
      erasingPointerRef.current = null;
    }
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
        zoom: clamp(Math.round((prev.zoom + delta) * 100) / 100, 0.3, 4.0),
      }));
    };

    el.addEventListener('wheel', onNativeWheel, { passive: false });
    return () => el.removeEventListener('wheel', onNativeWheel);
  }, [open, loadedImg]);

  const handleSelectPreset = (preset: SignatureScanPreset) => {
    const nextOptions = getPresetEnhanceOptions(preset);
    setActivePreset(preset);
    setOptions(nextOptions);
    setShowOriginal(false);
  };

  const updateOptions = (updater: (prev: SignatureEnhanceOptions) => SignatureEnhanceOptions) => {
    setActivePreset(null);
    setOptions(updater);
  };

  const handleAutoCenterClick = () => {
    if (!loadedImg) return;
    applyAutoFit(loadedImg, options);
  };

  const handleReset = () => {
    const nextOptions: SignatureEnhanceOptions = {
      ...getPresetEnhanceOptions('camscanner_auto'),
      removeWhiteBg: initialRemoveWhiteBg,
    };
    setActivePreset(initialRemoveWhiteBg ? 'camscanner_auto' : null);
    setOptions(nextOptions);
    setShowOriginal(false);
    setCanvasMode('move');
    setEraserStrokes([]);
    setTransform(DEFAULT_SIGNATURE_TRANSFORM);
    setBaseRotationDeg(0);
    setFineRotationDeg(0);
    setIsVerticalSignature(false);
    setDetectedAngleDeg(0);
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
        file?.name || 'signature.png',
        eraserStrokes
      );
      await onConfirm(processedFile);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'ไม่สามารถประมวลผลไฟล์ลายเซ็นได้');
    } finally {
      setConfirming(false);
    }
  };

  const displaySignerName = signerName?.trim() || 'ชื่อ - นามสกุล';
  const displaySignerPosition = signerPosition?.trim() || 'ตำแหน่ง / สังกัด';
  const shadowRemovalOn = options.shadowRemoval !== false;
  const isolateSignatureOn = options.isolateSignature !== false;
  const despeckleOn = options.despeckle !== false;
  const autoThresholdOn = options.autoThreshold === true && shadowRemovalOn;

  return (
    <ResponsiveModal
      open={open}
      onClose={confirming ? undefined : onCancel}
      title="สแกนและปรับแต่งลายเซ็นอัจฉริยะ (มาตรฐาน 2:1)"
      subtitle="ลบเงากระดาษอัตโนมัติ ตัดขอบโต๊ะ จัดแนวเอียง และปรับความคมชัดหมึกก่อนอัปโหลด"
      icon="fa-signature"
      maxWidthClass="max-w-5xl"
      zIndexClass="z-[9999]"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleReset}
              disabled={confirming || !loadedImg}
              className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition disabled:opacity-50 inline-flex items-center gap-1.5"
            >
              <i className="fa-solid fa-rotate-left" />
              รีเซ็ตค่าเริ่มต้น
            </button>
            <button
              type="button"
              onClick={handleAutoCenterClick}
              disabled={confirming || !loadedImg}
              className="px-3 py-2 rounded-xl border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 text-xs font-bold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 transition disabled:opacity-50 inline-flex items-center gap-1.5"
            >
              <i className="fa-solid fa-crosshairs" />
              จัดกึ่งกลางอัตโนมัติ
            </button>
          </div>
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

        {/* Quick Scan Preset Bar (3 One-Tap Modes) */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          {PRESET_OPTIONS.map((preset) => {
            const isSelected = activePreset === preset.value;
            return (
              <button
                key={preset.value}
                type="button"
                onClick={() => handleSelectPreset(preset.value)}
                disabled={!loadedImg}
                className={`p-2.5 rounded-xl border text-left transition flex items-start gap-2.5 disabled:opacity-50 ${
                  isSelected
                    ? 'bg-[#00744B] text-white border-[#00744B] shadow-sm'
                    : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:border-emerald-400 dark:hover:border-emerald-600'
                }`}
              >
                <span
                  className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 text-xs ${
                    isSelected
                      ? 'bg-white/20 text-white'
                      : 'bg-emerald-50 dark:bg-emerald-950/60 text-[#00744B] dark:text-emerald-400'
                  }`}
                >
                  <i className={`fa-solid ${preset.icon}`} />
                </span>
                <div className="min-w-0">
                  <div className="text-xs font-bold leading-tight truncate">{preset.label}</div>
                  <div
                    className={`text-[10px] mt-0.5 truncate ${
                      isSelected ? 'text-emerald-100' : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {preset.sublabel}
                  </div>
                </div>
              </button>
            );
          })}
        </div>

        {/* Smart Detection Status Badges */}
        {(isVerticalSignature || detectedAngleDeg !== 0) && (
          <div className="flex flex-wrap items-center gap-2">
            {isVerticalSignature && (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-[11px] font-bold text-amber-800 dark:text-amber-300">
                <i className="fa-solid fa-arrows-up-down" />
                ตรวจพบลายเซ็นทรงสูง — จัดสัดส่วนไม่ให้ขอบขาด
              </span>
            )}
            {detectedAngleDeg !== 0 && (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-[11px] font-bold text-emerald-800 dark:text-emerald-300">
                <i className="fa-solid fa-compass-drafting" />
                ปรับแนวเอียงอัตโนมัติ {detectedAngleDeg > 0 ? '+' : ''}
                {detectedAngleDeg}°
              </span>
            )}
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Left: Interactive 2:1 Crop Viewport */}
          <div className="lg:col-span-7 space-y-2.5">
            {/* Canvas Toolbar: Move / Eraser Mode + Before/After Compare */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800/80 p-0.5">
                <button
                  type="button"
                  onClick={() => setCanvasMode('move')}
                  disabled={!loadedImg}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition inline-flex items-center gap-1.5 ${
                    canvasMode === 'move'
                      ? 'bg-white dark:bg-slate-900 text-[#00744B] dark:text-emerald-400 shadow-xs'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <i className="fa-solid fa-up-down-left-right" />
                  เลื่อนตำแหน่ง (Move)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCanvasMode('eraser');
                    setShowOriginal(false);
                  }}
                  disabled={!loadedImg}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition inline-flex items-center gap-1.5 ${
                    canvasMode === 'eraser'
                      ? 'bg-[#00744B] text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <i className="fa-solid fa-eraser" />
                  ยางลบเก็บขอบ (Eraser)
                </button>
              </div>

              <button
                type="button"
                onClick={() => setShowOriginal((prev) => !prev)}
                disabled={!loadedImg}
                className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-bold transition inline-flex items-center gap-1.5 disabled:opacity-50 ${
                  showOriginal
                    ? 'bg-amber-500 text-white border-amber-500 shadow-xs'
                    : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
                title="เทียบภาพต้นฉบับ"
              >
                <i className={`fa-solid ${showOriginal ? 'fa-eye-slash' : 'fa-code-compare'}`} />
                {showOriginal ? 'ดูภาพหลังสแกน' : 'ดูภาพต้นฉบับ'}
              </button>
            </div>

            {/* Eraser Sub-Toolbar */}
            {canvasMode === 'eraser' && (
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/70 text-[11px]">
                <div className="flex items-center gap-1.5">
                  <span className="font-bold text-emerald-800 dark:text-emerald-300 mr-1">
                    ขนาดหัวลบ:
                  </span>
                  {ERASER_SIZES.map((sz) => (
                    <button
                      key={sz.value}
                      type="button"
                      onClick={() => {
                        setEraserRadius(sz.value);
                        setShowOriginal(false);
                      }}
                      className={`px-2 py-0.5 rounded-md font-bold border transition ${
                        eraserRadius === sz.value
                          ? 'bg-[#00744B] text-white border-[#00744B]'
                          : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      {sz.label}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setEraserStrokes((prev) => prev.slice(0, -1));
                      setShowOriginal(false);
                    }}
                    disabled={eraserStrokes.length === 0}
                    className="px-2 py-0.5 rounded-md border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 font-bold disabled:opacity-40 inline-flex items-center gap-1"
                  >
                    <i className="fa-solid fa-undo" />
                    ย้อนกลับ (Undo)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEraserStrokes([]);
                      setShowOriginal(false);
                    }}
                    disabled={eraserStrokes.length === 0}
                    className="px-2 py-0.5 rounded-md border border-rose-200 dark:border-rose-800 bg-white dark:bg-slate-900 text-rose-600 dark:text-rose-400 font-bold disabled:opacity-40 inline-flex items-center gap-1"
                  >
                    <i className="fa-solid fa-trash-can" />
                    ล้างรอยลบ
                  </button>
                </div>
              </div>
            )}

            <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
              <span className="font-bold text-slate-700 dark:text-slate-200">
                <i className="fa-solid fa-crop-simple text-emerald-600 mr-1.5" />
                กรอบลายเซ็นมาตรฐาน 2:1 (900 × 450 px)
              </span>
              <span>
                {canvasMode === 'eraser' && !showOriginal
                  ? 'ลากเพื่อลบจุดแปลกปลอม • เลื่อนลูกกลิ้งเพื่อซูม'
                  : 'ลากเพื่อเลื่อน • เลื่อนลูกกลิ้งเพื่อซูม'}
              </span>
            </div>

            <div
              ref={viewportRef}
              style={CHECKERBOARD_STYLE}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              className={`relative w-full aspect-[2/1] rounded-xl border-2 overflow-hidden touch-none select-none shadow-inner ${
                canvasMode === 'eraser' && !showOriginal
                  ? 'border-amber-500 cursor-crosshair'
                  : 'border-emerald-500/70 dark:border-emerald-600/70 cursor-grab active:cursor-grabbing'
              }`}
            >
              <canvas
                ref={canvasRef}
                width={PREVIEW_W}
                height={PREVIEW_H}
                className="w-full h-full block pointer-events-none"
              />

              {showOriginal && (
                <div className="absolute top-2 left-2 px-2.5 py-1 rounded-lg bg-amber-600/90 text-white text-[11px] font-bold shadow pointer-events-none flex items-center gap-1.5">
                  <i className="fa-solid fa-image" />
                  ภาพต้นฉบับ (ก่อนลบเงา)
                </div>
              )}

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
                <span className="text-xs font-bold text-slate-600 dark:text-slate-300 w-24 shrink-0">
                  ซูม ({Math.round(transform.zoom * 100)}%)
                </span>
                <input
                  type="range"
                  min={30}
                  max={400}
                  step={5}
                  value={Math.round(transform.zoom * 100)}
                  onChange={(e) =>
                    setTransform((prev) => ({ ...prev, zoom: Number(e.target.value) / 100 }))
                  }
                  className="flex-1 accent-[#00744B]"
                />
              </div>

              <div className="flex items-center gap-3">
                <span className="text-xs font-bold text-slate-600 dark:text-slate-300 w-24 shrink-0">
                  หมุน ({effectiveTransform.rotationDeg}°)
                </span>
                <input
                  type="range"
                  min={-18}
                  max={18}
                  step={0.5}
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

          {/* Right: Smart CamScanner & Ink Enhancement Controls */}
          <div className="lg:col-span-5 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-3">
            <div className="text-xs font-extrabold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
              <i className="fa-solid fa-sliders text-emerald-600" />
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
                    updateOptions((prev) => ({ ...prev, removeWhiteBg: !prev.removeWhiteBg }))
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
                <div className="space-y-2 pl-2 border-l-2 border-emerald-500/30">
                  {/* Smart Toggle 1: Shadow Removal + Low-Light */}
                  <label className="flex items-center justify-between gap-2 cursor-pointer">
                    <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                      ลบเงากระดาษและปรับแสงน้อย (CamScanner)
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={shadowRemovalOn}
                      onClick={() =>
                        updateOptions((prev) => {
                          const nextShadow = prev.shadowRemoval === false;
                          return {
                            ...prev,
                            shadowRemoval: nextShadow,
                            shadowStrength: nextShadow ? prev.shadowStrength || 88 : 0,
                            autoThreshold: nextShadow ? prev.autoThreshold : false,
                          };
                        })
                      }
                      className={`relative inline-flex h-4.5 w-8 shrink-0 rounded-full transition-colors ${
                        shadowRemovalOn ? 'bg-[#00744B]' : 'bg-slate-300 dark:bg-slate-600'
                      }`}
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform mt-0.5 ${
                          shadowRemovalOn ? 'translate-x-4' : 'translate-x-0.5'
                        }`}
                      />
                    </button>
                  </label>

                  {/* Smart Toggle 2: CCA Isolation */}
                  <label className="flex items-center justify-between gap-2 cursor-pointer">
                    <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                      ตัดขอบโต๊ะ/สิ่งแปลกปลอม เหลือเฉพาะลายเซ็น
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={isolateSignatureOn}
                      onClick={() =>
                        updateOptions((prev) => ({
                          ...prev,
                          isolateSignature: prev.isolateSignature === false,
                        }))
                      }
                      className={`relative inline-flex h-4.5 w-8 shrink-0 rounded-full transition-colors ${
                        isolateSignatureOn ? 'bg-[#00744B]' : 'bg-slate-300 dark:bg-slate-600'
                      }`}
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform mt-0.5 ${
                          isolateSignatureOn ? 'translate-x-4' : 'translate-x-0.5'
                        }`}
                      />
                    </button>
                  </label>

                  {/* Smart Toggle 3: Despeckle */}
                  <label className="flex items-center justify-between gap-2 cursor-pointer">
                    <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                      ลบจุดฝุ่น/เกรนกระดาษอัตโนมัติ
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={despeckleOn}
                      onClick={() =>
                        updateOptions((prev) => ({
                          ...prev,
                          despeckle: prev.despeckle === false,
                        }))
                      }
                      className={`relative inline-flex h-4.5 w-8 shrink-0 rounded-full transition-colors ${
                        despeckleOn ? 'bg-[#00744B]' : 'bg-slate-300 dark:bg-slate-600'
                      }`}
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform mt-0.5 ${
                          despeckleOn ? 'translate-x-4' : 'translate-x-0.5'
                        }`}
                      />
                    </button>
                  </label>

                  {/* Smart Toggle 4: Auto Threshold */}
                  <label className="flex items-center justify-between gap-2 cursor-pointer">
                    <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                      คำนวณจุดตัดพื้นหลังอัตโนมัติ
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={autoThresholdOn}
                      onClick={() =>
                        updateOptions((prev) => {
                          const nextAuto = !(prev.autoThreshold === true && prev.shadowRemoval !== false);
                          return {
                            ...prev,
                            autoThreshold: nextAuto,
                            shadowRemoval: nextAuto ? true : prev.shadowRemoval,
                            shadowStrength: nextAuto ? prev.shadowStrength || 88 : prev.shadowStrength,
                          };
                        })
                      }
                      className={`relative inline-flex h-4.5 w-8 shrink-0 rounded-full transition-colors ${
                        autoThresholdOn ? 'bg-[#00744B]' : 'bg-slate-300 dark:bg-slate-600'
                      }`}
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform mt-0.5 ${
                          autoThresholdOn ? 'translate-x-4' : 'translate-x-0.5'
                        }`}
                      />
                    </button>
                  </label>

                  {/* Manual Threshold Slider (dragging switches autoThreshold -> false immediately) */}
                  <div className={`flex items-center gap-2.5 pt-0.5 ${autoThresholdOn ? 'opacity-60' : ''}`}>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400 w-28 shrink-0">
                      ระดับตัดพื้น ({autoThresholdOn ? 'อัตโนมัติ' : options.bgThreshold})
                    </span>
                    <input
                      type="range"
                      min={130}
                      max={250}
                      step={1}
                      value={options.bgThreshold}
                      onChange={(e) =>
                        updateOptions((prev) => ({
                          ...prev,
                          autoThreshold: false,
                          bgThreshold: Number(e.target.value),
                        }))
                      }
                      className="flex-1 accent-[#00744B]"
                    />
                  </div>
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
                  updateOptions((prev) => ({ ...prev, inkContrast: Number(e.target.value) }))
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
                    onClick={() => updateOptions((prev) => ({ ...prev, boldness: opt.value }))}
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
                    onClick={() => updateOptions((prev) => ({ ...prev, colorMode: opt.value }))}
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

        {/* Realistic Official Document Preview Card (2-Mode Tab Switcher) */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/50 p-3 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-extrabold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
              <i className="fa-solid fa-file-lines text-emerald-600" />
              ตัวอย่างการแสดงผลจริงบนเอกสารราชการ (อัปเดตทันที)
            </div>
            <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-0.5">
              <button
                type="button"
                onClick={() => setPreviewTab('kp7')}
                className={`px-3 py-1 rounded-md text-[11px] font-bold transition ${
                  previewTab === 'kp7'
                    ? 'bg-[#00744B] text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                แบบ ก.พ. ๗
              </button>
              <button
                type="button"
                onClick={() => setPreviewTab('form3')}
                className={`px-3 py-1 rounded-md text-[11px] font-bold transition ${
                  previewTab === 'form3'
                    ? 'bg-[#00744B] text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                แบบ ๓ / หนังสือราชการ
              </button>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white text-slate-900 p-4 shadow-xs">
            {previewTab === 'kp7' ? (
              <div
                className="flex flex-col items-center justify-center py-1 text-center"
                style={{ fontFamily: "'Sarabun', sans-serif" }}
              >
                <div className="text-[13px] text-slate-800 leading-tight mb-1">
                  ขอรับรองว่าข้อมูลที่ข้าพเจ้ากรอกเป็นความจริงทุกประการ
                </div>
                <div
                  className="relative w-72 flex items-end justify-center"
                  style={{ height: `${Math.round(KP7_PREVIEW_H * SIGNATURE_BASELINE_RATIO) + 12}px` }}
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
                <div className="text-[14px] text-slate-800 mt-5 leading-tight">({displaySignerName})</div>
                <div className="text-[12px] text-slate-600 mt-0.5 leading-tight">{displaySignerPosition}</div>
              </div>
            ) : (
              <div
                className="flex flex-col items-center justify-center py-1 text-center"
                style={{ fontFamily: "'Sarabun', sans-serif" }}
              >
                <div
                  className="relative w-80 flex items-end justify-center"
                  style={{ height: `${Math.round(KP7_PREVIEW_H * SIGNATURE_BASELINE_RATIO) + 12}px` }}
                >
                  {previewDataUrl && (
                    <img
                      src={previewDataUrl}
                      alt="ตัวอย่างลายเซ็นบนแบบ ๓ / หนังสือราชการ"
                      style={{
                        width: `${KP7_PREVIEW_W}px`,
                        height: `${KP7_PREVIEW_H}px`,
                        bottom: `${Math.round((1 - SIGNATURE_BASELINE_RATIO) * -KP7_PREVIEW_H)}px`,
                      }}
                      className="absolute left-[46%] -translate-x-1/2 object-contain pointer-events-none"
                    />
                  )}
                  <div className="text-[14px] text-slate-800 whitespace-nowrap leading-none">
                    ลงชื่อ ............................................ ผู้ขออนุญาต
                  </div>
                </div>
                <div className="text-[14px] text-[#1A3E8C] font-medium mt-5 leading-tight">
                  ({displaySignerName})
                </div>
                <div className="text-[12px] text-slate-700 mt-0.5 leading-tight">{displaySignerPosition}</div>
              </div>
            )}
          </div>
        </div>
      </div>
    </ResponsiveModal>
  );
}
