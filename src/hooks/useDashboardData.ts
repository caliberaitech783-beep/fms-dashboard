import type { ReportPreview } from "../types/reports";
import { equipmentView } from "../services/categoryReport";
import { useEffect, useRef, useState } from "react";
import type { DashboardOverview } from "../types/dashboard";
import type { Alert, DashboardFilters, IntegrationSource, Report, WhatsAppDeliveryLog, WhatsAppReportSchedule } from "../types/fleet";
import type { FleetVehicleRow } from "../services/fleetService";
import { dashboardService } from "../services/dashboardService";
import { isVolvoCeView, loadCeFleet, type CeFleet } from "../services/volvoCeService";
import { fleetService } from "../services/fleetService";
import { alertService } from "../services/alertService";
import { integrationService } from "../services/integrationService";
import { reportService } from "../services/reportService";
import { whatsappReportService } from "../services/whatsappReportService";

export interface DashboardDataState {
  category?: ReportPreview;
  ceFleet?: CeFleet;
  overview: DashboardOverview | null;
  fleetRows: FleetVehicleRow[];
  alerts: Alert[];
  integrations: IntegrationSource[];
  reports: Report[];
  whatsAppSchedules: WhatsAppReportSchedule[];
  whatsAppDeliveryLogs: WhatsAppDeliveryLog[];
  loading: boolean;
  error: string | null;
}

export function useDashboardData(filters: DashboardFilters, refreshKey: number, section: string = "management") {
  const [state, setState] = useState<DashboardDataState>({
    overview: null,
    fleetRows: [],
    alerts: [],
    integrations: [],
    reports: [],
    whatsAppSchedules: [],
    whatsAppDeliveryLogs: [],
    loading: true,
    error: null,
  });

  const previousFilters = useRef(filters);
  const previousRefresh = useRef(refreshKey);
  useEffect(() => {
    let mounted = true;
    let retry: number | undefined;
    const controller = new AbortController();
    const useCe = section === "management" && isVolvoCeView(filters);

    const changed = previousFilters.current !== filters;
    previousFilters.current = filters;
    setState((current) => ({ ...current, ceFleet: useCe && !changed ? current.ceFleet : undefined, category: undefined, overview: changed ? null : current.overview, loading: true, error: null }));

    const update = (patch: Partial<DashboardDataState>) => {
      if (mounted) setState((current) => ({ ...current, ...patch }));
    };
    const load = async () => {
      const manual = previousRefresh.current !== refreshKey;
      previousRefresh.current = refreshKey;
      switch (section) {
        case "management":
          if (useCe) {
            const ceFleet = await loadCeFleet(filters, false, manual);
            update({ ceFleet, error: null });
            break;
          }
          if (equipmentView(filters)) {
            const category = await reportService.getReportPreview("Utilization Report",filters);
            update({category});
            if (mounted && category.processing) retry = window.setTimeout(() => {
              void load().catch(() => update({error:"Equipment report refresh failed."}));
            }, 10000);
            break;
          }
          update({ overview: await dashboardService.getOverview(filters, (overview) => {
            if (mounted) setState(current => {
              const keepCompleted = !changed && current.overview && !current.overview.periodNotice;
              return keepCompleted ? current : { ...current, overview };
            });
          }, controller.signal) });
          break;
        case "fleet": {
          const [fleetRows, alerts] = await Promise.all([fleetService.getVehicles(filters), alertService.getAlerts(filters)]);
          update({ fleetRows, alerts });
          break;
        }
        case "master-data": update({ fleetRows: await fleetService.getVehicles(filters) }); break;
        case "reports": update({ reports: await reportService.getReports() }); break;
        case "integrations": update({ integrations: await integrationService.getIntegrationStatus() }); break;
        case "whatsapp": {
          const [whatsAppSchedules, whatsAppDeliveryLogs] = await Promise.all([whatsappReportService.getSchedules(), whatsappReportService.getDeliveryLogs()]);
          update({ whatsAppSchedules, whatsAppDeliveryLogs });
          break;
        }
      }
      update({ loading: false });
    };
    // Coalesce quick filter changes before starting expensive OEM requests.
    const timer = window.setTimeout(() => { void load()
      .catch((error: Error) => {
        if (!mounted) {
          return;
        }

        setState((current) => ({
          ...current,
          loading: false,
          error: error.message,
        }));
      }); }, changed ? 120 : 0);

    const refreshCe = useCe ? window.setInterval(() => {
      void load().catch(() => update({ error: "Volvo CE refresh failed. Please retry." }));
    }, 15 * 60000) : undefined;
    return () => {
      window.clearInterval(refreshCe);
      window.clearTimeout(timer);
      window.clearTimeout(retry);
      mounted = false;
      controller.abort();
    };
  }, [filters, refreshKey, section]);

  return state;
}
