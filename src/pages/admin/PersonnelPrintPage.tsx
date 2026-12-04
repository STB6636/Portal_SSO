import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useSettings } from '@/contexts/SettingsContext';
import { useMasterData } from '@/hooks/useMasterData';
import { createPersonnelHierarchyComparator } from '@/lib/masterDataSort';
import { cleanDisplaySegment, formatCivilServantPosition } from '@/lib/positionFormatter';
import { QUERY_KEYS } from '@/lib/queryClient';
import { getTodayBeFileTag } from '@/lib/thaiDate';
import { personnelService } from '@/services/personnelService';
import { PersonnelPrintShell } from '@/features/personnel-print/PersonnelPrintShell';
import {
  consumePersonnelPrintJob,
  toSlimPersonnelPrintRows,
  type PersonnelRosterPrintPayload,
  type PersonnelRosterPrintRow,
} from '@/features/personnel-print/personnelPrintNavigation';
import { renderPersonnelRosterPages } from '@/features/personnel-print/personnelRosterCanvasRenderer';
import type { PersonnelDirectoryItem } from '@/types/domain.types';

function buildDefaultHeaderOrg(params: {
  organizationName?: string;
  bureauName?: string;
}): string {
  const parts: string[] = [];
  for (const raw of [params.bureauName, params.organizationName]) {
    const clean = (raw || '').trim();
    if (clean && !parts.includes(clean)) {
      parts.push(clean);
    }
  }
  return parts.join(' ');
}

export default function PersonnelPrintPage() {
  const [searchParams] = useSearchParams();
  const jobId = searchParams.get('job');
  const { settings } = useSettings();
  const { data: master } = useMasterData();

  const jobPayload = useMemo<PersonnelRosterPrintPayload | null>(
    () => consumePersonnelPrintJob(jobId),
    [jobId]
  );

  // Graceful live fallback when opened directly or reloaded after 60s TTL
  const {
    data: livePersonnel = [],
    isLoading: loadingLive,
    error: liveError,
  } = useQuery({
    queryKey: QUERY_KEYS.personnel(),
    queryFn: () => personnelService.listDirectory(),
    enabled: !jobPayload,
  });

  const hierarchyComparator = useMemo(() => createPersonnelHierarchyComparator(master), [master]);

  const rows = useMemo<PersonnelRosterPrintRow[]>(() => {
    if (jobPayload) return jobPayload.rows;
    if (livePersonnel.length === 0) return [];
    const sorted = [...livePersonnel].sort(hierarchyComparator);
    const formatPosition = (r: PersonnelDirectoryItem) =>
      cleanDisplaySegment(r.position_display) ||
      formatCivilServantPosition(r.position_name, r.position_level_name, r.position_type_name, {
        positionTypeCode: r.position_type_code,
        bureauName: r.bureau_name,
        officeName: r.office_name,
        departmentName: r.department_name,
        divisionName: r.division_name,
        fallbackBureauName: settings.bureau_name,
      });
    return toSlimPersonnelPrintRows(sorted, formatPosition);
  }, [jobPayload, livePersonnel, hierarchyComparator, settings.bureau_name]);

  const defaultHeaderOrg = useMemo(
    () =>
      buildDefaultHeaderOrg({
        bureauName: jobPayload?.bureauName ?? settings.bureau_name,
        organizationName: jobPayload?.organizationName ?? settings.organization_name,
      }),
    [jobPayload?.bureauName, jobPayload?.organizationName, settings.bureau_name, settings.organization_name]
  );

  const [headerOrgText, setHeaderOrgText] = useState<string>('');
  const [headerOrgTouched, setHeaderOrgTouched] = useState(false);
  const [useThaiNumerals, setUseThaiNumerals] = useState(true);
  const [maskCidEnabled, setMaskCidEnabled] = useState(false);
  const [resetSeqPerGroup, setResetSeqPerGroup] = useState(true);

  const [pageDataUrls, setPageDataUrls] = useState<string[]>([]);
  const [rendering, setRendering] = useState(false);
  const [renderError, setRenderError] = useState<string | null>(null);

  const effectiveHeaderOrg = headerOrgTouched ? headerOrgText : defaultHeaderOrg;
  const filterSummary = jobPayload?.filterSummary || '';

  useEffect(() => {
    const prevTitle = document.title;
    document.title = `บัญชีรายชื่อบุคลากร_${getTodayBeFileTag()}`;
    return () => {
      document.title = prevTitle;
    };
  }, []);

  useEffect(() => {
    if (rows.length === 0) {
      setPageDataUrls([]);
      setRendering(false);
      setRenderError(null);
      return;
    }

    let cancelled = false;
    setRendering(true);
    setRenderError(null);

    const timer = window.setTimeout(() => {
      void renderPersonnelRosterPages(rows, {
        headerOrgText: effectiveHeaderOrg,
        filterSummary,
        useThaiNumerals,
        maskCidEnabled,
        resetSeqPerGroup,
      })
        .then((urls) => {
          if (cancelled) return;
          setPageDataUrls(urls);
        })
        .catch((err: unknown) => {
          if (cancelled) return;
          setRenderError(
            err instanceof Error ? err.message : 'เกิดข้อผิดพลาดในการสร้างเอกสาร PDF บุคลากร'
          );
        })
        .finally(() => {
          if (!cancelled) {
            setRendering(false);
          }
        });
    }, 60);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [rows, effectiveHeaderOrg, filterSummary, useThaiNumerals, maskCidEnabled, resetSeqPerGroup]);

  const errorMessage =
    renderError || (liveError instanceof Error ? liveError.message : null);

  const subtitle = useMemo(() => {
    const parts = ['A4 แนวนอน (Landscape) 300 DPI', `บุคลากร ${rows.length.toLocaleString('en-US')} คน`];
    if (filterSummary) {
      parts.push(filterSummary);
    }
    return parts.join(' · ');
  }, [rows.length, filterSummary]);

  const optionsSlot = (
    <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
      <div className="md:col-span-5">
        <label className="bma-label" htmlFor="personnel-print-header-org">
          หัวกระดาษชื่อหน่วยงาน / สังกัด
        </label>
        <input
          id="personnel-print-header-org"
          type="text"
          value={effectiveHeaderOrg}
          onChange={(e) => {
            setHeaderOrgTouched(true);
            setHeaderOrgText(e.target.value);
          }}
          placeholder="เช่น สำนักเทศกิจ กรุงเทพมหานคร"
          className="bma-input text-xs py-1.5"
        />
      </div>

      <div className="md:col-span-7 flex flex-wrap items-center gap-4 pb-1">
        <label className="inline-flex items-center gap-2 cursor-pointer select-none font-bold text-slate-700 dark:text-slate-200">
          <input
            type="checkbox"
            checked={useThaiNumerals}
            onChange={(e) => setUseThaiNumerals(e.target.checked)}
            className="w-4 h-4 accent-[#00744B] rounded"
          />
          <span>ใช้เลขไทย (๐-๙)</span>
        </label>

        <label className="inline-flex items-center gap-2 cursor-pointer select-none font-bold text-slate-700 dark:text-slate-200">
          <input
            type="checkbox"
            checked={maskCidEnabled}
            onChange={(e) => setMaskCidEnabled(e.target.checked)}
            className="w-4 h-4 accent-[#00744B] rounded"
          />
          <span>ปกปิดเลขบัตรประชาชน (PDPA)</span>
        </label>

        <label className="inline-flex items-center gap-2 cursor-pointer select-none font-bold text-slate-700 dark:text-slate-200">
          <input
            type="checkbox"
            checked={resetSeqPerGroup}
            onChange={(e) => setResetSeqPerGroup(e.target.checked)}
            className="w-4 h-4 accent-[#00744B] rounded"
          />
          <span>เริ่มลำดับที่ 1 ใหม่ทุกกลุ่มสังกัด</span>
        </label>
      </div>
    </div>
  );

  return (
    <PersonnelPrintShell
      title="บัญชีรายชื่อบุคลากร (A4 แนวนอน)"
      subtitle={subtitle}
      pageDataUrls={pageDataUrls}
      fileBaseName={`Personnel_Roster_${getTodayBeFileTag()}`}
      rendering={rendering}
      loading={!jobPayload && loadingLive}
      loadingText="กำลังโหลดรายชื่อบุคลากรสำหรับจัดพิมพ์..."
      error={errorMessage}
      emptyText="ไม่พบข้อมูลบุคลากรสำหรับจัดพิมพ์บัญชีรายชื่อ"
      optionsSlot={optionsSlot}
      fallbackRoute="/admin/personnel"
    />
  );
}
