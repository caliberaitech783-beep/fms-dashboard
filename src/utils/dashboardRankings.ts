import type { VehiclePerformanceRow } from "../types/dashboard";

export function dashboardRankings(rows: VehiclePerformanceRow[]) {
  const used = new Set<string>();
  function takeUnique(sorted: VehiclePerformanceRow[]) {
    const result: VehiclePerformanceRow[] = [];
    for (const row of sorted) {
      const { id, vehicleNumber, trackerId } = row.vehicle;
      const keys = [id, vehicleNumber, trackerId].map((value, index) => {
        const code = value?.toUpperCase().replace(/[^A-Z0-9]/g, "");
        return code ? `${index}:${code}` : "";
      }).filter(Boolean);
      if (keys.some(key => used.has(key))) continue;
      keys.forEach(key => used.add(key));
      result.push(row);
      if (result.length === 10) break;
    }
    return result;
  }

  const eligible = rows.filter(row => Number.isFinite(row.efficiency));
  // Keep truck km/L separate from equipment L/hr on mixed fleets.
  function rank(direction: 1 | -1) {
    return takeUnique([...eligible].sort((a, b) => {
      const truck = a.vehicle.assetCategory === "Truck";
      if (truck !== (b.vehicle.assetCategory === "Truck")) return truck ? -1 : 1;
      return direction * (a.efficiency! - b.efficiency!);
    }));
  }
  const highEfficiencyVehicles = rank(-1);
  const lowEfficiencyVehicles = rank(1);
  const idleVehicles = rows
    .filter(row => Number.isFinite(row.idlePercentage))
    .sort((a, b) => b.idlePercentage! - a.idlePercentage!)
    .slice(0, 10);
  return { highEfficiencyVehicles, lowEfficiencyVehicles, idleVehicles };
}
