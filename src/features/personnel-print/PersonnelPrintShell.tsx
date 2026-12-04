import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useUiStore } from '@/stores/useUiStore';
import {
  A4_LANDSCAPE_HEIGHT,
  A4_LANDSCAPE_WIDTH,
} from './personnelRosterCanvasRenderer';

export interface PersonnelPrintShellProps {
  title: string;
  subtitle?: string;
  pageDataUrls: string[];
  pageLabels?: string[];
  fileBaseName: string;
  rendering?: boolean;
  loading?: boolean;
  loadingText?: string;
  error?: string | null;
  emptyText?: string;
  optionsSlot?: ReactNode;
  fallbackRoute?: string;
}

const ZOOM_PRESETS = ['fit', 60, 75, 100, 125, 150] as const;
type ZoomLevel = (typeof ZOOM_PRESETS)[number];

const BASE_PREVIEW_PX = 1040;

function PreviewPageCanvas({
  dataUrl,
  width,
  height,
  alt,
}: {
  dataUrl: string;
  width: number;
  height: number;
  alt: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !dataUrl) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    };
    img.src = dataUrl;

    return () => {
      cancelled = true;
    };
  }, [dataUrl, width, height]);

  return (
    <canvas
      ref={canvasRef}
      width={width}
      height={height}
      aria-label={alt}
      className="w-full h-auto block select-none bg-white"
    />
  );
}

export function PersonnelPrintShell({
  title,
  subtitle,
  pageDataUrls,
  pageLabels,
  fileBaseName,
  rendering = false,
  loading = false,
  loadingText = 'กำลังโหลดข้อมูลบุคลากรสำหรับสร้างเอกสาร...',
  error = null,
  emptyText = 'ไม่พบข้อมูลบุคลากรสำหรับพิมพ์เอกสาร',
  optionsSlot,
  fallbackRoute = '/admin/personnel',
}: PersonnelPrintShellProps) {
  const navigate = useNavigate();
  const showToast = useUiStore((s) => s.showToast);

  const [zoom, setZoom] = useState<ZoomLevel>('fit');
  const [viewMode, setViewMode] = useState<'all' | number>('all');
  const [showOptions, setShowOptions] = useState(false);

  const totalPages = Math.max(1, pageDataUrls.length);

  useEffect(() => {
    if (typeof viewMode === 'number' && viewMode > totalPages) {
      setViewMode('all');
    }
  }, [viewMode, totalPages]);

  const handlePrint = () => {
    if (rendering || pageDataUrls.length === 0) {
      showToast('กรุณารอระบบสร้างภาพเอกสารให้เสร็จก่อนพิมพ์', 'warning');
      return;
    }
    window.print();
  };

  const handleDownloadPng = (pageIndex: number) => {
    const url = pageDataUrls[pageIndex];
    if (!url) return;
    const safeBase = (fileBaseName || 'personnel-roster').replace(
      /[^\u0E00-\u0E7Fa-zA-Z0-9_-]+/g,
      '_'
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeBase}_Page${pageIndex + 1}.png`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    showToast(`ดาวน์โหลดหน้า ${pageIndex + 1} (300 DPI PNG) สำเร็จ`, 'success');
  };

  const handleDownloadAllPng = () => {
    if (pageDataUrls.length === 0) return;
    pageDataUrls.forEach((_, idx) => {
      window.setTimeout(() => handleDownloadPng(idx), idx * 250);
    });
  };

  const handleCloseOrBack = () => {
    if (window.opener) {
      window.close();
      return;
    }
    if (window.history.length > 1) {
      navigate(-1);
    } else {
      navigate(fallbackRoute);
    }
  };

  const previewWidthStyle =
    zoom === 'fit'
      ? { width: `min(100%, ${BASE_PREVIEW_PX}px)` }
      : { width: `${Math.round((BASE_PREVIEW_PX * zoom) / 100)}px` };

  const visibleIndices =
    viewMode === 'all'
      ? pageDataUrls.map((_, idx) => idx)
      : pageDataUrls[viewMode - 1]
        ? [viewMode - 1]
        : [];

  return (
    <div className="min-h-screen bg-[#E7ECE9] dark:bg-[#0B132B] text-slate-800 dark:text-slate-100 flex flex-col">
      {/* Scoped @page A4 landscape override (preserves global A4 portrait for KP.7) */}
      <style>{'@media print { @page { size: A4 landscape; margin: 0; } }'}</style>

      {/* Top BMA Emerald Action Toolbar (Hidden completely in @media print) */}
      <header className="portal-screen-only kp7-no-print sticky top-0 z-30 bg-gradient-to-r from-[#00351B] via-[#00744B] to-[#00A368] text-white border-b-2 border-[#F6DE51]/85 shadow-lg">
        <div className="max-w-7xl mx-auto px-3 sm:px-5 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={handleCloseOrBack}
              className="w-9 h-9 rounded-xl bg-white/10 hover:bg-white/20 flex items-center justify-center transition shrink-0"
              title="ปิดแท็บ / ย้อนกลับ"
            >
              <i className="fa-solid fa-arrow-left" />
            </button>
            <div className="min-w-0">
              <h1 className="font-extrabold text-sm sm:text-base truncate flex items-center gap-2">
                <i className="fa-solid fa-file-lines text-[#F6DE51]" />
                <span>{title}</span>
              </h1>
              <p className="text-[11px] text-emerald-100/90 truncate">
                {subtitle ? `${subtitle} · ` : 'A4 แนวนอน (Landscape) 300 DPI · '}
                ทั้งหมด {pageDataUrls.length || 1} หน้า · กด Ctrl+P เพื่อพิมพ์หรือบันทึก PDF ได้ทันที
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            {/* Page Filter */}
            {pageDataUrls.length > 0 && (
              <div className="inline-flex items-center rounded-xl bg-white/10 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setViewMode('all')}
                  className={`px-2.5 py-1 rounded-lg font-bold transition ${
                    viewMode === 'all'
                      ? 'bg-white text-[#00351B]'
                      : 'text-emerald-50 hover:bg-white/10'
                  }`}
                >
                  ทุกหน้า ({totalPages})
                </button>
                {totalPages <= 10 ? (
                  Array.from({ length: totalPages }, (_, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => setViewMode(idx + 1)}
                      className={`px-2 py-1 rounded-lg font-bold transition ${
                        viewMode === idx + 1
                          ? 'bg-white text-[#00351B]'
                          : 'text-emerald-50 hover:bg-white/10'
                      }`}
                    >
                      {idx + 1}
                    </button>
                  ))
                ) : (
                  <select
                    aria-label="เลือกหน้า"
                    value={viewMode === 'all' ? 'all' : String(viewMode)}
                    onChange={(e) =>
                      setViewMode(e.target.value === 'all' ? 'all' : Number(e.target.value))
                    }
                    className="bg-transparent text-white font-bold px-2 py-1 rounded-lg outline-none text-xs"
                  >
                    <option value="all" className="text-slate-900">
                      ทุกหน้า
                    </option>
                    {Array.from({ length: totalPages }, (_, idx) => (
                      <option key={idx} value={idx + 1} className="text-slate-900">
                        หน้า {idx + 1}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            )}

            {/* Zoom (60% - 150% + Fit) */}
            <div className="hidden lg:inline-flex items-center rounded-xl bg-white/10 p-0.5 text-xs">
              {ZOOM_PRESETS.map((z) => (
                <button
                  key={String(z)}
                  type="button"
                  onClick={() => setZoom(z)}
                  className={`px-2 py-1 rounded-lg font-bold transition ${
                    zoom === z
                      ? 'bg-white text-[#00351B]'
                      : 'text-emerald-50 hover:bg-white/10'
                  }`}
                >
                  {z === 'fit' ? 'พอดีจอ' : `${z}%`}
                </button>
              ))}
            </div>

            {optionsSlot && (
              <button
                type="button"
                onClick={() => setShowOptions((v) => !v)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition inline-flex items-center gap-1.5 border ${
                  showOptions
                    ? 'bg-emerald-300/25 border-emerald-200/75 text-white'
                    : 'bg-white/10 border-white/15 text-emerald-50 hover:bg-white/20'
                }`}
              >
                <i className="fa-solid fa-sliders" />
                <span className="hidden sm:inline">ตัวเลือกเอกสาร</span>
              </button>
            )}

            <button
              type="button"
              disabled={rendering || pageDataUrls.length === 0}
              onClick={handleDownloadAllPng}
              className="px-3 py-1.5 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-bold transition inline-flex items-center gap-1.5 disabled:opacity-50"
              title="ดาวน์โหลดไฟล์ PNG ความละเอียด 300 DPI ทุกหน้า"
            >
              <i className="fa-solid fa-download" />
              <span className="hidden sm:inline">บันทึก PNG</span>
            </button>

            <button
              type="button"
              disabled={rendering || pageDataUrls.length === 0}
              onClick={handlePrint}
              className="px-4 py-1.5 rounded-xl bg-[#F6DE51] hover:bg-amber-300 text-slate-950 text-xs font-extrabold shadow-md transition inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              <i className="fa-solid fa-print" />
              <span>พิมพ์ / บันทึก PDF (A4)</span>
            </button>
          </div>
        </div>

        {/* Collapsible Options Drawer */}
        {optionsSlot && showOptions && (
          <div className="bg-white dark:bg-[#11231B] text-slate-800 dark:text-slate-100 border-t border-emerald-100 dark:border-emerald-900/70">
            <div className="max-w-7xl mx-auto px-4 sm:px-6 py-4 text-xs">{optionsSlot}</div>
          </div>
        )}
      </header>

      {/* Screen Preview Area */}
      <main className="portal-screen-only kp7-no-print flex-1 overflow-auto py-6 px-3 sm:px-6">
        {loading ? (
          <div className="max-w-lg mx-auto my-20 bma-card p-8 text-center space-y-3">
            <i className="fa-solid fa-spinner fa-spin text-3xl text-[#00744B]" />
            <p className="font-bold text-sm">{loadingText}</p>
          </div>
        ) : error ? (
          <div className="max-w-lg mx-auto my-20 bma-card p-8 text-center space-y-3">
            <i className="fa-solid fa-triangle-exclamation text-3xl text-rose-500" />
            <p className="font-bold text-sm text-rose-600 dark:text-rose-400">{error}</p>
            <button type="button" onClick={handleCloseOrBack} className="bma-btn-outline text-xs">
              กลับหน้าหลัก
            </button>
          </div>
        ) : pageDataUrls.length === 0 && !rendering ? (
          <div className="max-w-lg mx-auto my-20 bma-card p-8 text-center space-y-3">
            <i className="fa-solid fa-file-circle-xmark text-3xl text-slate-400" />
            <p className="font-bold text-sm text-slate-500 dark:text-slate-300">{emptyText}</p>
            <button type="button" onClick={handleCloseOrBack} className="bma-btn-outline text-xs">
              กลับหน้าหลัก
            </button>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-6">
            {rendering && (
              <div className="px-4 py-2 rounded-full bg-[#00744B] text-white text-xs font-bold shadow flex items-center gap-2">
                <i className="fa-solid fa-spinner fa-spin" />
                <span>กำลังวาดเอกสารความละเอียด 300 DPI...</span>
              </div>
            )}

            {visibleIndices.map((idx) => (
              <div key={idx} className="flex flex-col items-center gap-2 w-full">
                <div className="flex items-center justify-between w-full" style={previewWidthStyle}>
                  <span className="text-xs font-extrabold text-slate-600 dark:text-emerald-200">
                    หน้า {idx + 1} / {totalPages}
                    {pageLabels?.[idx] ? ` — ${pageLabels[idx]}` : ''}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleDownloadPng(idx)}
                    className="text-xs font-bold text-[#00744B] dark:text-emerald-300 hover:underline inline-flex items-center gap-1"
                  >
                    <i className="fa-solid fa-image" />
                    บันทึกเฉพาะหน้านี้
                  </button>
                </div>

                <div
                  style={previewWidthStyle}
                  className="bg-white rounded-sm shadow-2xl border border-slate-300/80 overflow-hidden"
                >
                  <PreviewPageCanvas
                    dataUrl={pageDataUrls[idx]}
                    width={A4_LANDSCAPE_WIDTH}
                    height={A4_LANDSCAPE_HEIGHT}
                    alt={`${title} หน้า ${idx + 1}`}
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </main>

      {/* Dedicated Native Print Sheets (Hidden on Screen, Exact A4 Landscape on Print / Ctrl+P) */}
      <div className="portal-print-only" aria-hidden="true">
        {pageDataUrls.map((src, idx) => (
          <div key={idx} className="portal-print-sheet-landscape">
            <img src={src} alt={`${title} Page ${idx + 1}`} />
          </div>
        ))}
      </div>
    </div>
  );
}
