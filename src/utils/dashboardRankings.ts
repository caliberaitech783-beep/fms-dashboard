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

  const highFuelVehicles = takeUnique([...rows].sort((a, b) => b.fuelConsumedLitres - a.fuelConsumedLitres));
  // Keep unlike units separate. Lower km/L and higher L/hr are less efficient.
  const lowEfficiencyVehicles = takeUnique(rows.filter(row => Number.isFinite(row.efficiency))
    .sort((a, b) => {
      const truck = a.vehicle.fuelMeasurementUnit === "km/L";
      if (truck !== (b.vehicle.fuelMeasurementUnit === "km/L")) return truck ? -1 : 1;
      return truck ? a.efficiency! - b.efficiency! : b.efficiency! - a.efficiency!;
    }));
  return { highFuelVehicles, lowEfficiencyVehicles };
}
