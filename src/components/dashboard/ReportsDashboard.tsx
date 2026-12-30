import { lazy, Suspense } from "react";
import { liuGongDailyFilters, previousLiuGongDay } from "../../utils/filterState";
import { equipmentMasterService } from "../../services/equipmentMasterService";
import { mergeCeExports } from "../../utils/cePerformance";
import { ArrowLeft, Clock, Download, FileSpreadsheet, FileText, RefreshCw, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useAuth } from "../../auth/AuthContext";
import { hasPermission } from "../../auth/permissions";
import {
  findReportCategory,
  findReportItem,
  latestReportTimestamp,
  normalizeReportPath,
  normalizeReportStatus,
  reportCategories,
  summarizeReportStatuses,
} from "../../config/reportCategories";
import type { DashboardFilters, Report } from "../../types/fleet";
import type { ReportView } from "../../types/reportCategories";
import type { ReportPreview, ReportType } from "../../types/reports";
import { reportService } from "../../services/reportService";
import { formatElapsedSeconds, formatDateTime, makeCsvFileName, titleCase } from "../../utils/formatters";
import { visibleReportColumns } from "../../utils/reportColumns";
import {
  emptyReportExplorerState,
  normalizeReportExplorerState,
  sortReportRows,
  type ReportExplorerState,
  type ReportRow,
} from "../../utils/reportExplorer";
import { Button } from "../ui/Button";
import { DataTable, type DataTableColumn } from "../ui/DataTable";
import { EmptyState } from "../ui/EmptyState";
import { LoadingState } from "../ui/LoadingState";
import { Panel } from "../ui/Panel";
import { StatusBadge } from "../ui/StatusBadge";
import { EmptyReportState } from "../reports/EmptyReportState";
import { ReportBreadcrumb } from "../reports/ReportBreadcrumb";
import { ReportCategoryCard } from "../reports/ReportCategoryCard";
import { ReportCategoryPage } from "../reports/ReportCategoryPage";
import { ReportStatusBadge } from "../reports/ReportStatusBadge";
import {
  DriverStandstillReportPreview,
  driverStandstillColumns,
  driverStandstillPrint,
} from "./DriverStandstillReportPreview";
import { SmartPrintButton } from "../../smartPrint/SmartPrintButton";
import { reportPrintJob } from "../../smartPrint/sources";
import { ReportDrilldownRows } from "./ReportDrilldownRows";
import { ReportExplorerControls } from "./ReportExplorerControls";

const CasePage=lazy(()=>import("../../caseAnalytics/CasePage"));

interface ReportsDashboardProps {
  onFiltersChange?: (filters: DashboardFilters) => void;
  reports: Report[];
  filters: DashboardFilters;
  loading: boolean;
  refreshKey: number;
  onTimingComplete?: (message: string, elapsedMs: number) => void;
}

const REPORT_SORT_METRIC_HINTS = [
  "standstill",
  "idling",
  "fuel",
  "production",
  "efficiency",
  "utilization",
  "running",
  "idle",
  "trips",
  "distance",
  "percentage",
  "hours",
  "count",
  "score",
  "retry",
];

function defaultReportSortColumn(
  reportType: ReportType,
  company: DashboardFilters["company"],
  columns: string[],
  rows: ReportRow[],
): string {
  const driverwiseDefault = company === "Scania"
    ? "Idling (% of engine running time)"
    : "Standstill (%)";

  if (reportType === "Driverwise Standstill Tracking" && columns.includes(driverwiseDefault)) {
    return driverwiseDefault;
  }

  const metricColumn = columns.find((column) => {
    const normalizedColumn = column.toLowerCase().replace(/[^a-z0-9]+/g, "");
    return REPORT_SORT_METRIC_HINTS.some((hint) => normalizedColumn.includes(hint));
  });
  if (metricColumn) {
    return metricColumn;
  }

  const numericColumn = columns.find((column) => rows.some((row) => {
    const value = row[column];
    return typeof value === "number" || (typeof value === "string" && /^-?\d+(?:\.\d+)?$/.test(value.trim()));
  }));

  return numericColumn ?? columns[0] ?? "";
}

export function ReportsDashboard({
  onFiltersChange,
  reports,
  filters,
  refreshKey,
  onTimingComplete,
}: ReportsDashboardProps) {
  const { currentUser } = useAuth();
  const [currentPath, setCurrentPath] = useState(() => {
    const pathname = window.location.pathname.startsWith("/reports")
      ? window.location.pathname
      : "/reports";
    return normalizeReportPath(pathname);
  });
  const [previewRequestKey, setPreviewRequestKey] = useState(0);
  const [preview, setPreview] = useState<ReportPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const manualGenerationRef = useRef(false);
  const previewSelectionRef = useRef("");
  const [busyReportType, setBusyReportType] = useState<ReportType | null>(null);
  const [explorerState, setExplorerState] = useState<ReportExplorerState>(emptyReportExplorerState);
  const [downloadState, setDownloadState] = useState<{
    open: boolean;
    status: "running" | "done";
    format: "CSV" | "PDF" | "Excel";
    reportType: ReportType;
    startedAt: number;
    elapsedMs: number;
  } | null>(null);
  const closeDownloadRef = useRef<HTMLButtonElement | null>(null);
  const timingCompleteRef = useRef(onTimingComplete);

  const categoryViews = useMemo(() => {
    const reportsByType = new Map(reports.map((report) => [report.type, report]));

    return reportCategories.map((category) => ({
      category,
      reports: category.reports
        .filter((item) => !item.requiredPermission || hasPermission(currentUser, item.requiredPermission))
        .map<ReportView>((item) => {
          const source = reportsByType.get(item.reportType) ?? null;
          return {
            item,
            source,
            status: normalizeReportStatus(source?.status),
            generatedAt: source?.generatedAt ?? null,
            exportFormats: source?.exportFormats ?? [],
          };
        }),
    }));
  }, [currentUser, reports]);
  const visibleCategoryViews = categoryViews.filter((entry) => entry.reports.length > 0);
  const activeCategory = findReportCategory(currentPath);
  const activeCategoryView = visibleCategoryViews.find((entry) => entry.category.id === activeCategory?.id);
  const activeItem = findReportItem(currentPath);
  const activeReport = visibleCategoryViews
    .flatMap((entry) => entry.reports)
    .find((report) => report.item.route === activeItem?.route);
  const canPreview = Boolean(activeItem && activeReport && activeItem.id !== "case-analytics");
  const selectedReport = activeItem?.reportType ?? "Daily Fuel Consumption Report";
  const group = filters.fleetGroup ?? "All";
  const oem = selectedReport === "LiuGong Report" ? "LiuGong" : (selectedReport === "CASE Report" || selectedReport === "CASE Analytics") ? "Case" : selectedReport === "Eicher Report" ? "Eicher" : null;
  const incompatible = oem && group !== "All" && (oem === "Case" ? group !== "Other equipment" :
    oem === "Eicher" ? group !== "Trucks" : group === "Other equipment" || group === "Payloaders");
  const needsOem = Boolean(oem && (filters.company !== oem || incompatible));
  useEffect(() => {
    if (needsOem && oem) onFiltersChange?.({ ...filters, company:oem, modelNumber:"All",
      ...(incompatible ? {fleetGroup:oem === "Case" ? "Other equipment" : "Trucks",assetCategory:oem === "Case" ? "HEMM" : "Truck",siteId:"All"} : {}) });
  }, [needsOem, oem, incompatible, filters, onFiltersChange]);
  const shortcuts = group === "EV" ? ["liugong","shift-wise-fuel"] :
    group === "Excavators" ? ["utilization","shift-wise-fuel","running-time","idle-time"] :
    group === "Payloaders" ? ["utilization"] : group === "Other equipment" ? ["case-analytics","case","shift-wise-fuel"] :
    filters.company === "Eicher" ? ["eicher","shift-wise-fuel","tracker-health"] :
    ["driver-standstill","fuel-summary","shift-wise-fuel","vehicle-efficiency",...(filters.company === "LiuGong" ? ["liugong"] : [])];
  const titleFor = (id:string, label:string) => group === "EV" && id === "liugong" ? "EV energy & charging" :
    group === "EV" && id === "shift-wise-fuel" ? "Shift-wise EV energy" :
    group === "Payloaders" && id === "utilization" ? "Payloader inventory" :
    group === "Excavators" && id === "utilization" ? filters.company==="Volvo" ? "Volvo CE excavator performance" : "Excavator overview" : label;
  const reportTitle = activeItem && titleFor(activeItem.id,activeItem.name);
  const hasReportData = Boolean(preview?.rows.length && (preview.oem !== "LiuGong" || preview.rows.some(row => Number(row["Intervals"] ?? row["Days reported"]) > 0)));
  const canExportReports = hasPermission(currentUser, "reports:export");

  useEffect(() => {
    const syncPath = () => {
      if (!window.location.pathname.startsWith("/reports")) {
        return;
      }

      const requestedPath = window.location.pathname;
      const normalizedPath = normalizeReportPath(requestedPath);
      if (requestedPath !== normalizedPath || window.location.search) {
        window.history.replaceState({}, "", normalizedPath);
      }
      setCurrentPath(normalizedPath);
    };

    if (
      !window.location.pathname.startsWith("/reports")
      && new URLSearchParams(window.location.search).get("section") === "reports"
    ) {
      window.history.replaceState({}, "", "/reports");
    }
    syncPath();
    window.addEventListener("popstate", syncPath);
    window.addEventListener("reports:root", syncPath);
    return () => {
      window.removeEventListener("popstate", syncPath);
      window.removeEventListener("reports:root", syncPath);
    };
  }, []);

  useEffect(() => {
    timingCompleteRef.current = onTimingComplete;
  }, [onTimingComplete]);

  useEffect(() => {
    if (needsOem) return;
    if (!canPreview) {
      setBusyReportType(null);
      setPreview(null);
      setPreviewLoading(false);
      return;
    }

    let mounted = true;
    let poll: number | undefined;
    let frame: number | undefined;
    const forceRefresh = manualGenerationRef.current;
    manualGenerationRef.current = false;
    const selection = JSON.stringify([selectedReport, filters]);
    if (previewSelectionRef.current !== selection) setPreview(null);
    previewSelectionRef.current = selection;
    const requestedAt = new Date();
    const startedAt = performance.now();
    setElapsedMs(0);
    setPreviewLoading(true);
    const clock = window.setInterval(() => setElapsedMs(performance.now() - startedAt), 500);
    const finish = (message: string) => {
      window.clearInterval(clock);
      setPreviewLoading(false);
      setBusyReportType(null);
      // Allow the rendered table to paint before reporting end-to-end elapsed time.
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => timingCompleteRef.current?.(message, performance.now() - startedAt));
      });
    };
    const load = async (refresh: boolean) => {
      try {
        const result = await reportService.getReportPreview(selectedReport, filters, { forceRefresh: refresh, requestedAt });
        if (!mounted) return;
        setPreview(result);
        if (result.processing) {
          poll = window.setTimeout(() => void load(false), 5000);
          return;
        }
        finish(result.error ? "Report unavailable" : result.rows.length ? "Report loaded" : "No report data for these filters");
      } catch {
        if (!mounted) return;
        setPreview(null);
        finish("Report failed");
      }
    };
    void load(forceRefresh);
    return () => {
      mounted = false;
      window.clearInterval(clock);
      window.clearTimeout(poll);
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [canPreview, filters, previewRequestKey, refreshKey, selectedReport, needsOem]);

  useEffect(() => {
    setExplorerState({
      ...emptyReportExplorerState,
      sortDirection: "desc",
    });
  }, [filters.company, selectedReport]);

  useEffect(() => {
    if (!downloadState?.open || downloadState.status !== "running") {
      return;
    }

    const interval = window.setInterval(() => {
      setDownloadState((current) => current && current.status === "running"
        ? { ...current, elapsedMs: performance.now() - current.startedAt }
        : current);
    }, 100);

    return () => window.clearInterval(interval);
  }, [downloadState?.open, downloadState?.status]);

  useEffect(() => {
    if (downloadState?.status === "done") {
      closeDownloadRef.current?.focus();
    }
  }, [downloadState?.status]);

  const explorerColumns = useMemo(() => (
    selectedReport === "Driverwise Standstill Tracking" && preview?.period && preview.oem !== "LiuGong"
      ? driverStandstillColumns(preview).filter((column) => preview?.columns.includes(column))
      : visibleReportColumns(preview?.columns ?? [])
  ), [preview?.columns, preview?.period, preview?.oem, selectedReport]);

  useEffect(() => {
    if (previewLoading || explorerColumns.length === 0) {
      return;
    }

    setExplorerState((current) => {
      if (preview?.frozen) {
        return { ...current, sortColumn: "", thenSortColumn: "" };
      }
      if (current.sortColumn && explorerColumns.includes(current.sortColumn)) {
        return current;
      }

      const sortColumn = defaultReportSortColumn(
        selectedReport,
        filters.company,
        explorerColumns,
        preview?.rows ?? [],
      );
      return sortColumn
        ? { ...current, sortColumn, sortDirection: "desc" }
        : current;
    });
  }, [explorerColumns, filters.company, preview?.frozen, preview?.rows, previewLoading, selectedReport]);

  const activeExplorerState = useMemo(
    () => normalizeReportExplorerState(explorerState, explorerColumns),
    [explorerColumns, explorerState],
  );
  const exploredRows = useMemo(
    () => sortReportRows(preview?.rows ?? [], activeExplorerState),
    [activeExplorerState, preview?.rows],
  );
  const canExportPreview = Boolean(
    canExportReports
    && preview
    && !previewLoading
    && !preview.error
    && exploredRows.length > 0
    && (filters.company !== "Scania" || preview.live === true),
  );

  const reportColumns: DataTableColumn<Report>[] = [
    { header: "Report", render: (row) => <span className="font-semibold text-coal-900">{row.name}</span>, className: "min-w-64" },
    { header: "Type", render: (row) => row.type },
    { header: "Generated", render: (row) => formatDateTime(row.generatedAt) },
    { header: "Formats", render: (row) => row.exportFormats.join(", ") },
    { header: "Status", render: (row) => <StatusBadge status={row.status} /> },
  ];

  const closeDownloadDialog = () => setDownloadState(null);

  const navigate = (route: string) => {
    const normalizedRoute = normalizeReportPath(route);
    if (window.location.pathname !== normalizedRoute || window.location.search) {
      window.history.pushState({}, "", normalizedRoute);
    }
    setCurrentPath(normalizedRoute);
  };

  const openReport = (report: ReportView) => {
    navigate(report.item.redirectTo ?? report.item.route);
  };

  const generateReport = (report: ReportView) => {
    manualGenerationRef.current = true;
    const route = normalizeReportPath(report.item.redirectTo ?? report.item.route);
    setBusyReportType(report.item.reportType);
    if (currentPath === route) {
      setPreviewRequestKey((current) => current + 1);
    } else {
      navigate(route);
    }
  };

  const handleDownload = async (format: "CSV" | "PDF" | "Excel") => {
    if (!preview || !canExportPreview) {
      return;
    }

    const startedAt = performance.now();
    const exploredPreview: ReportPreview = {
      ...preview,
      displayTitle: reportTitle !== activeItem?.name ? reportTitle : undefined,
      oem: preview.oem || filters.company,
      columns: explorerColumns,
      rows: exploredRows,
    };
    const csvFileName = makeCsvFileName(selectedReport, filters.siteId, filters.shift, filters.dateTo).replace(/^shift_wise_fuel_report/i, group === "EV" ? "shift_wise_ev_energy" : "shift_wise_fuel_report");
    setDownloadState({
      open: true,
      status: "running",
      format,
      reportType: selectedReport,
      startedAt,
      elapsedMs: 0,
    });

    try {
      if (format === "CSV") {
        reportService.exportCsv(exploredPreview, csvFileName);
      } else if (format === "PDF") {
        await reportService.exportPdf(
          exploredPreview,
          csvFileName.replace(/\.csv$/, ".pdf"),
          { company: filters.company, shift: filters.shift, siteId: filters.siteId, dateFrom: filters.dateFrom, dateTo: filters.dateTo, timeFrom: filters.timeFrom, timeTo: filters.timeTo },
        );
      } else {
        await reportService.exportExcel(exploredPreview, csvFileName.replace(/\.csv$/, ".xlsx"));
      }

      const elapsedMs = performance.now() - startedAt;
      setDownloadState({
        open: true,
        status: "done",
        format,
        reportType: selectedReport,
        startedAt,
        elapsedMs,
      });
      onTimingComplete?.("Report downloaded", elapsedMs);
    } catch {
      setDownloadState(null);
      onTimingComplete?.("Report download failed", performance.now() - startedAt);
    }
  };

  const createPrintJob = () => {
    const report = preview!;
    const driverwise = selectedReport === "Driverwise Standstill Tracking" && report.period && report.oem !== "LiuGong";
    return reportPrintJob({
      title: report.displayTitle ?? reportTitle ?? selectedReport,
      preview: report,
      rows: exploredRows,
      columns: explorerColumns,
      filters,
      groupBy: activeExplorerState.drilldownColumn,
      subGroupBy: activeExplorerState.subDrilldownColumn,
      ...(driverwise ? driverStandstillPrint(report) : {
        summary: report.summary,
        header: reportColumnLabel(selectedReport),
      }),
    });
  };

  const handleCardDownload = async (report: ReportView, format: "PDF" | "Excel") => {
    if (!canExportReports || report.status !== "ready") {
      return;
    }

    const startedAt = performance.now();
    setBusyReportType(report.item.reportType);
    setDownloadState({
      open: true,
      status: "running",
      format,
      reportType: report.item.reportType,
      startedAt,
      elapsedMs: 0,
    });

    try {
      const reportPreview = await reportService.getReportPreview(report.item.reportType, filters, { forceRefresh: true });
      if (reportPreview.error || reportPreview.rows.length === 0) {
        throw new Error(reportPreview.error?.message ?? "No report data is available to export.");
      }
      if (filters.company === "Scania" && reportPreview.live !== true) {
        throw new Error("A live Scania report is required before export.");
      }

      const fileName = makeCsvFileName(report.item.reportType, filters.siteId, filters.shift, filters.dateTo);
      if (format === "PDF") {
        await reportService.exportPdf(
          { ...reportPreview, oem: reportPreview.oem || filters.company },
          fileName.replace(/\.csv$/, ".pdf"),
          { company: filters.company, shift: filters.shift, siteId: filters.siteId, dateFrom: filters.dateFrom, dateTo: filters.dateTo, timeFrom: filters.timeFrom, timeTo: filters.timeTo },
        );
      } else {
        await reportService.exportExcel(
          { ...reportPreview, oem: reportPreview.oem || filters.company },
          fileName.replace(/\.csv$/, ".xlsx"),
        );
      }

      const elapsedMs = performance.now() - startedAt;
      setDownloadState({
        open: true,
        status: "done",
        format,
        reportType: report.item.reportType,
        startedAt,
        elapsedMs,
      });
      onTimingComplete?.("Report downloaded", elapsedMs);
    } catch {
      setDownloadState(null);
      onTimingComplete?.("Report download failed", performance.now() - startedAt);
    } finally {
      setBusyReportType(null);
    }
  };

  let pageContent: ReactNode;

  if (currentPath === "/reports") {
    pageContent = (
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
        <div className="col-span-full flex flex-wrap items-center gap-3 rounded-xl border border-coal-200 bg-white p-4">
          <strong>{group === "All" ? "Fleet" : group} reports</strong>
          {shortcuts.map(id=>{
            const report = visibleCategoryViews.flatMap(entry=>entry.reports).find(r=>r.item.id === id);
            return report && <Button key={id} onClick={()=>openReport(report)}>{titleFor(id,report.item.name)}</Button>;
          })}
        </div>
        {visibleCategoryViews.map(({ category, reports: categoryReports }) => (
          <ReportCategoryCard
            key={category.id}
            category={category}
            reportCount={categoryReports.length}
            counts={summarizeReportStatuses(categoryReports)}
            lastUpdated={latestReportTimestamp(categoryReports)}
            onOpen={navigate}
          />
        ))}
      </div>
    );
  } else if (activeCategory && activeCategoryView && currentPath === activeCategory.route) {
    const categoryReports = activeCategoryView.reports;
    pageContent = (
      <ReportCategoryPage
        key={activeCategory.id}
        category={activeCategory}
        reports={categoryReports}
        canExport={canExportReports}
        busyReportType={busyReportType}
        onNavigate={navigate}
        onOpen={openReport}
        onGenerate={generateReport}
        onDownload={handleCardDownload}
      />
    );
  } else if (activeReport && activeItem?.id==="case-analytics") {
    pageContent=<Suspense fallback={<p>Loading CASE Analytics…</p>}><CasePage filters={filters} refreshKey={refreshKey} canExport={canExportReports} back={()=>navigate("/reports/oem")}/></Suspense>;
  } else if (activeCategory && activeCategoryView && activeItem && activeReport) {
    const isWaiting = previewLoading || activeReport.status === "queued" || activeReport.status === "processing";
    pageContent = (
      <div className="space-y-6">
        <ReportBreadcrumb
          items={[
            { label: "Reports", route: "/reports" },
            { label: activeCategory.name, route: activeCategory.route },
            { label: activeItem.name },
          ]}
          onNavigate={navigate}
        />

        <div className="rounded-xl border border-coal-200 bg-white p-5 shadow-sm">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-2xl font-semibold text-coal-950">{reportTitle}</h1>
                <ReportStatusBadge status={previewLoading || preview?.processing ? "processing" : preview?.error ? "failed" : hasReportData ? "ready" : "not_generated"} />
              </div>
              <p className="mt-2 max-w-3xl text-sm leading-6 text-coal-600">{reportTitle !== activeItem.name ? "Equipment Master selection and available OEM measurements." : activeItem.description}</p>
            </div>
            <Button
              icon={<ArrowLeft aria-hidden="true" className="h-4 w-4" />}
              onClick={() => navigate(activeCategory.route)}
            >
              Back to {activeCategory.name}
            </Button>
          </div>
        </div>

        <Panel
          title={reportTitle !== activeItem.name ? reportTitle : selectedReport}
          subtitle={previewLoading ? `Loading report · ${formatElapsedSeconds(elapsedMs)} elapsed` : preview ? `Preview generated ${formatDateTime(preview.generatedAt)}` : "Generating preview"}
          actions={
            <div className="flex flex-wrap items-end gap-2">
              {preview && !previewLoading && (
                <ReportExplorerControls
                  columns={explorerColumns}
                  state={activeExplorerState}
                  onChange={setExplorerState}
                  singleSort
                  explicitSortDirections
                />
              )}
              {activeItem.supportsGenerate && (
                <Button
                  icon={<RefreshCw className={`h-4 w-4 ${busyReportType === selectedReport ? "animate-spin" : ""}`} />}
                  disabled={busyReportType === selectedReport || isWaiting}
                  onClick={() => generateReport(activeReport)}
                >
                  {activeReport.status === "failed" ? "Retry" : isWaiting ? "In Progress" : "Generate"}
                </Button>
              )}
              {canExportReports && (
                <>
                  <SmartPrintButton disabled={!canExportPreview} createJob={createPrintJob} />
                  <Button
                    icon={<Download className="h-4 w-4" />}
                    variant="primary"
                    disabled={!canExportPreview}
                    onClick={() => handleDownload("CSV")}
                  >
                    CSV
                  </Button>
                  <Button
                    icon={<FileText className="h-4 w-4" />}
                    disabled={!canExportPreview}
                    onClick={() => handleDownload("PDF")}
                  >
                    PDF
                  </Button>
                  <Button
                    icon={<FileSpreadsheet className="h-4 w-4" />}
                    disabled={!canExportPreview}
                    onClick={() => handleDownload("Excel")}
                  >
                    Excel
                  </Button>
                </>
              )}
            </div>
          }
        >
          {previewLoading && preview && !preview.processing && <p role="status" className="mb-3 text-sm text-coal-500">Refreshing report. The previous generated result remains visible until the update finishes.</p>}
          {!preview ? (
            <LoadingState />
          ) : selectedReport === "Driverwise Standstill Tracking" && preview.period && preview.oem !== "LiuGong" ? (
            <DriverStandstillReportPreview
              preview={preview}
              rows={exploredRows}
              drilldownColumn={activeExplorerState.drilldownColumn}
              subDrilldownColumn={activeExplorerState.subDrilldownColumn}
            />
          ) : (
            <div className="space-y-3">
              {preview.error && (
                <div className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">
                  {preview.error.message}
                </div>
              )}
              {!preview.error && preview.notice && (
                <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                  {preview.notice}
                  {preview.oem === "LiuGong" && preview.period?.shift === "ALL_DAY" && !hasReportData && <Button onClick={() => onFiltersChange?.(previousLiuGongDay(filters))}>View previous day</Button>}
                  {preview.oem === "LiuGong" && !preview.period && <Button onClick={() => onFiltersChange?.(liuGongDailyFilters(filters))}>Use daily totals | All Shifts</Button>}
                </div>
              )}
              {preview.oem === "LiuGong" && preview.period && <p className="text-sm text-coal-600">{preview.period.shift === "ALL_DAY" ? "Daily totals" : preview.period.shift === "All" ? "All shifts" : preview.period.shift === "custom" ? "Custom period" : "Shift " + preview.period.shift} | {filters.dateFrom} to {filters.dateTo} | {new Set(preview.rows.map(row=>row["Machine S/N"])).size} machines</p>}
              {preview.ceSections && selectedReport==="Utilization Report" && !previewLoading &&
                <CeImport key={preview.generatedAt} preview={preview} apply={result=>setPreview(current=>current===preview?result:current)} />}
              {preview.ceSections ? preview.ceSections.map(section=><section key={section.title}>
                <h3 className="my-3 font-semibold">{section.title} · {exploredRows.length} rows</h3>
                <ReportPreviewTable reportType={selectedReport} columns={section.columns} rows={exploredRows}
                  drilldownColumn={activeExplorerState.drilldownColumn} subDrilldownColumn={activeExplorerState.subDrilldownColumn}/>
              </section>) : !preview.processing && <ReportPreviewTable
                reportType={selectedReport}
                columns={explorerColumns}
                rows={exploredRows}
                drilldownColumn={activeExplorerState.drilldownColumn}
                subDrilldownColumn={activeExplorerState.subDrilldownColumn}
              />}
            </div>
          )}
        </Panel>

        <Panel title="Report Register" subtitle="Generated report status and available formats.">
          {preview ? (
            <DataTable columns={reportColumns} rows={[{ id: selectedReport, name: selectedReport, type: selectedReport, filters: {}, generatedAt: preview.generatedAt, exportFormats: preview.rows.length && !preview.error ? ["PDF", "Excel", "CSV"] : [], status: preview.processing ? "processing" : preview.error ? "failed" : hasReportData ? "ready" : "not_generated" } as Report]} getRowKey={(row) => row.id} />
          ) : activeReport.source ? (
            <DataTable columns={reportColumns} rows={[activeReport.source]} getRowKey={(row) => row.id} />
          ) : (
            <EmptyReportState />
          )}
        </Panel>
      </div>
    );
  } else {
    pageContent = (
      <div className="space-y-5">
        <ReportBreadcrumb items={[{ label: "Reports", route: "/reports" }, { label: "Unavailable" }]} onNavigate={navigate} />
        <EmptyReportState />
        <Button icon={<ArrowLeft className="h-4 w-4" />} onClick={() => navigate("/reports")}>
          Back to Reports
        </Button>
      </div>
    );
  }

  return (
    <>
      {pageContent}
      {downloadState?.open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-coal-950/45 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="download-status-title"
          onKeyDown={(event) => {
            if (downloadState.status === "done" && (event.key === "Enter" || event.key === "Tab")) {
              event.preventDefault();
              closeDownloadDialog();
            }
          }}
        >
          <div className="w-full max-w-md rounded-lg border border-coal-200 bg-white p-5 shadow-command">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-md bg-ore-50 text-ore-700">
                  <Clock className="h-5 w-5" />
                </div>
                <div>
                  <h3 id="download-status-title" className="text-lg font-semibold text-coal-950">
                    {downloadState.status === "done" ? "Report download complete" : "Downloading report"}
                  </h3>
                  <p className="mt-1 text-sm text-coal-500">
                    {downloadState.format} export for {downloadState.reportType}
                  </p>
                </div>
              </div>
              {downloadState.status === "done" && (
                <button
                  type="button"
                  onClick={closeDownloadDialog}
                  className="rounded-md p-1 text-coal-500 hover:bg-coal-100 hover:text-coal-800"
                  aria-label="Close download status"
                >
                  <X className="h-5 w-5" />
                </button>
              )}
            </div>

            <div className="mt-5 rounded-md border border-coal-200 bg-coal-50 p-3">
              <p className="text-xs font-semibold uppercase text-coal-500">Time taken</p>
              <p className="mt-1 text-2xl font-semibold text-coal-950">{formatDuration(downloadState.elapsedMs)}</p>
            </div>

            <div className="mt-5 flex justify-end">
              <Button
                ref={closeDownloadRef}
                onClick={closeDownloadDialog}
                disabled={downloadState.status !== "done"}
                variant={downloadState.status === "done" ? "primary" : "secondary"}
              >
                {downloadState.status === "done" ? "Close" : "Please wait"}
              </Button>
            </div>
            {downloadState.status === "done" && (
              <p className="mt-3 text-xs text-coal-500">Press Enter or Tab to close this message.</p>
            )}
          </div>
        </div>
      )}
    </>
  );
}

const reportColumnLabel = (reportType: ReportType) => (column: string) =>
  reportType === "Eicher Report" || reportType === "CASE Report" ? column : titleCase(column);

interface ReportPreviewTableProps {
  reportType: ReportType;
  columns: string[];
  rows: ReportRow[];
  drilldownColumn: string;
  subDrilldownColumn: string;
}

function ReportPreviewTable({
  reportType,
  columns,
  rows,
  drilldownColumn,
  subDrilldownColumn,
}: ReportPreviewTableProps) {
  if (!rows.length) {
    return <EmptyState title="No data available" message="Try changing the selected filters." />;
  }

  return (
    <div className="max-h-[560px] overflow-auto">
      <table className="min-w-full border-separate border-spacing-0 text-left text-sm">
        <thead className="sticky top-0 z-10 bg-coal-50">
          <tr>
            {columns.map((column) => (
              <th
                key={column}
                className="whitespace-nowrap border-b border-coal-200 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-coal-500"
              >
                {reportColumnLabel(reportType)(column)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <ReportDrilldownRows
            rows={rows}
            drilldownColumn={drilldownColumn}
            subDrilldownColumn={subDrilldownColumn}
            columnCount={columns.length}
            renderRow={(row, index) => (
              <tr key={`${reportType}-${String(row[columns[0]] ?? "row")}-${index}`}>
                {columns.map((column) => (
                  <td key={column} className="border-b border-coal-100 px-3 py-2 text-coal-700">
                    {typeof row[column] === "number" ? (row[column] as number).toLocaleString("en-IN", { maximumFractionDigits: 2 }) : String(row[column] ?? "-")}
                  </td>
                ))}
              </tr>
            )}
          />
        </tbody>
      </table>
    </div>
  );
}

function CeImport({preview,apply}:{preview:ReportPreview;apply:(p:ReportPreview)=>void}) {
  const [status,setStatus]=useState("");
  if(preview.source==="Volvo exports") return <p>Showing file dates instead of the selected shift. Select Generate to return to FMS readings.</p>;
  return <details className="rounded border p-3">
    <summary className="cursor-pointer font-semibold">Merge Volvo exports for engine modes and travel</summary>
    <p className="my-2">Select the original XLSX and fuel CSV together. FMS reads the workbook on the server using Equipment Master import permissions. This preview replaces live values and does not save changes.</p>
    <input type="file" multiple accept=".xlsx,.csv" aria-label="Volvo operating modes and fuel files" disabled={status==="Reading files…"} onChange={async event=>{
      const files=Array.from(event.target.files??[]);
      event.target.value="";
      const book=files.find(f=>/\.xlsx$/i.test(f.name)), fuel=files.find(f=>/\.csv$/i.test(f.name));
      if(files.length!==2 || !book || !fuel || files.some(f=>f.size>2000000)) return setStatus("Choose one XLSX and one CSV up to 2 MB each.");
      setStatus("Reading files…");
      try { apply(mergeCeExports(preview,await equipmentMasterService.previewWorkbook(book),await fuel.text(),book.name,fuel.name)); }
      catch(error) { setStatus((error as Error).message); }
    }}/>
    <span role="status">{status}</span>
  </details>;
}

function formatDuration(milliseconds: number): string {
  if (milliseconds < 1000) {
    return `${Math.max(1, Math.round(milliseconds))} ms`;
  }

  return `${(milliseconds / 1000).toFixed(2)} sec`;
}
