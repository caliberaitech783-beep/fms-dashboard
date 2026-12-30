export type Tone = "" | "bad" | "warn";
export interface PrintRow {
  kind: "row" | "group" | "total";
  cells: string[];
  tones?: Tone[];
  level?: number;
}
export interface PrintTable { title: string; columns: string[]; rows: PrintRow[] }
export interface PrintKpi { label: string; value: string; note?: string }
export interface PrintChart { title: string; svg: SVGSVGElement; width: number; height: number }
export interface PrintJob {
  title: string;
  meta: string[];
  notice?: string;
  kpis: PrintKpi[];
  charts: PrintChart[];
  tables: PrintTable[];
}

export type Paper = "A4" | "A3";
export type Orientation = "portrait" | "landscape";
export interface PrintOptions {
  paper: Paper;
  orientation: "auto" | Orientation;
  textSize: "auto" | "large" | "compact";
  hideEmpty: boolean;
  inkSaver: boolean;
  /** Keys made by columnKey() and sectionKey() that the person switched off. */
  excluded: ReadonlySet<string>;
}
export const defaultPrintOptions: PrintOptions = {
  paper: "A4", orientation: "auto", textSize: "auto", hideEmpty: true, inkSaver: false, excluded: new Set(),
};
export const columnKey = (table: number, column: number) => `column:${table}:${column}`;
export const sectionKey = (section: string) => `section:${section}`;

export const PAGE_MARGIN_MM = 10;
export const pageSize = (paper: Paper, orientation: Orientation) => {
  const [short, long] = paper === "A3" ? [297, 420] : [210, 297];
  return orientation === "portrait" ? { width: short, height: long } : { width: long, height: short };
};

const MM_PER_PT = 0.3528;
/** Left and right cell padding together, in mm. The page stylesheet uses the same value. */
export const CELL_PADDING_MM = 2.4;
const READABLE_PORTRAIT_PT = 8.5, LARGEST_PT = 10, SMALLEST_PT = 7;

export const isBlank = (value: string) => /^[\s\-–—]*$/.test(value);
export const isNumeric = (value: string) => /^[-+]?[\d,]*\.?\d+(?::\d{2}){0,2}\s*(?:%|[a-zA-Z³/²°]{1,6})?$/.test(value.trim());

/** Columns whose every known value is a number, so they can be right aligned. */
export function numericColumns(table: PrintTable): boolean[] {
  return table.columns.map((_, index) => {
    const values = table.rows.filter(row => row.kind === "row").map(row => row.cells[index] ?? "").filter(value => !isBlank(value));
    return index > 0 && values.length > 0 && values.every(isNumeric);
  });
}

export function emptyColumns(table: PrintTable): number[] {
  const rows = table.rows.filter(row => row.kind === "row");
  if (!rows.length) return [];
  return table.columns.flatMap((_, index) => rows.every(row => isBlank(row.cells[index] ?? "")) ? [index] : []);
}

/** Approximate Arial width in em. It errs slightly wide so that text does not spill. */
function textWidth(value: string) {
  let width = 0;
  for (const char of value) {
    width += /[A-Z@%&mwMW]/.test(char) ? 0.74 : /[iljtf.,:;|'!()\-/ ]/.test(char) ? 0.34 : 0.57;
  }
  return width;
}
/** The narrowest em width that keeps words whole and wraps to at most maxLines lines. */
function neededWidth(value: string, maxLines: number) {
  const words = value.split(/\s+/).map(word => word.length > 26 ? word.slice(0, 26) : word);
  return Math.max(...words.map(textWidth), textWidth(value) / maxLines * (maxLines > 1 ? 1.15 : 1));
}

export interface TablePart { columns: number[]; widths: number[] }
export interface TablePlan { index: number; fontPt: number; hiddenEmpty: string[]; parts: TablePart[] }
export interface PrintPlan { orientation: Orientation; tables: TablePlan[] }

/** Choose orientation, text size and, only when nothing else fits, a split of the columns over several tables. */
export function planPrint(tables: PrintTable[], options: PrintOptions): PrintPlan {
  const selected = tables.flatMap((table, index) => {
    if (options.excluded.has(sectionKey(`table:${index}`))) return [];
    const empty = options.hideEmpty ? emptyColumns(table) : [];
    const columns = table.columns.map((_, column) => column)
      .filter(column => !empty.includes(column) && !options.excluded.has(columnKey(index, column)));
    if (!columns.length) return [];
    const needs = columns.map(column => {
      const header = neededWidth(table.columns[column], 3) * 1.08;
      return table.rows.reduce((width, row) => {
        if (row.kind === "group") return width;
        const value = row.cells[column] ?? "";
        const needed = neededWidth(value, value.length <= 20 ? 1 : value.length <= 40 ? 2 : 3) * (row.kind === "total" ? 1.08 : 1);
        return Math.max(width, needed);
      }, header);
    });
    const hiddenEmpty = empty.filter(column => !options.excluded.has(columnKey(index, column))).map(column => table.columns[column]);
    return [{ index, columns, needs, hiddenEmpty }];
  });
  const usable = (orientation: Orientation) => pageSize(options.paper, orientation).width - PAGE_MARGIN_MM * 2;
  const required = (needs: number[], pt: number) => needs.reduce((sum, em) => sum + em * pt * MM_PER_PT + CELL_PADDING_MM, 0);
  const largest = options.textSize === "compact" ? 7.5 : LARGEST_PT;
  const smallest = options.textSize === "large" ? LARGEST_PT : SMALLEST_PT;
  const bestSize = (needs: number[], orientation: Orientation, floor: number) => {
    for (let pt = largest; pt >= floor; pt -= 0.5) if (required(needs, pt) <= usable(orientation)) return pt;
    return null;
  };
  const portraitFloor = Math.max(smallest, Math.min(READABLE_PORTRAIT_PT, largest));
  const orientation = options.orientation !== "auto" ? options.orientation
    : selected.every(table => bestSize(table.needs, "portrait", portraitFloor) !== null) ? "portrait" : "landscape";
  const width = usable(orientation);

  return {
    orientation,
    tables: selected.map(({ index, columns, needs, hiddenEmpty }) => {
      const fits = bestSize(needs, orientation, smallest);
      const fontPt = fits ?? (options.textSize === "auto" ? 8 : largest);
      const groups: number[][] = [];
      if (fits !== null) groups.push(columns.map((_, i) => i));
      else {
        // Repeat the first column so that every row can still be identified.
        let current = [0];
        for (let i = 1; i < columns.length; i++) {
          if (current.length > 1 && required([...current, i].map(n => needs[n]), fontPt) > width) { groups.push(current); current = [0]; }
          current.push(i);
        }
        groups.push(current);
      }
      return {
        index, fontPt, hiddenEmpty,
        parts: groups.map(group => {
          const minimum = group.map(i => needs[i] * fontPt * MM_PER_PT + CELL_PADDING_MM);
          const total = minimum.reduce((a, b) => a + b, 0);
          return { columns: group.map(i => columns[i]), widths: minimum.map(value => value / total * 100) };
        }),
      };
    }),
  };
}
