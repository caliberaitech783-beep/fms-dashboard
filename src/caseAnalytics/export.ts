import { strToU8, zipSync } from "fflate";
import { buildTabularPdf } from "../utils/tabularPdf.ts";
import type { Row } from "./model.ts";

function escape(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
export function exportData(
  kind: "PDF" | "Excel",
  title: string,
  rows: Row[],
  from: string,
  to: string,
  note: string,
) {
  const columns = Object.keys(rows[0]);
  if (kind === "PDF")
    return buildTabularPdf(
      {
        reportType: "CASE Analytics",
        oem: "CASE",
        displayTitle: title,
        notice: note,
        rows,
        columns,
        generatedAt: new Date().toISOString(),
      },
      { dateFrom: from, dateTo: to, timeFrom: "00:00", timeTo: "23:59" },
    );
  const sheetName = title.slice(0, 31);
  const grid = [
    [title],
    [from + " to " + to + " IST"],
    [note],
    columns,
    ...rows.map((r) => columns.map((c) => r[c])),
  ];
  const widths = columns.map((c, i) =>
    Math.min(
      52,
      Math.max(
        14,
        c.length + 6,
        ...grid.slice(4).map((r) => String(r[i] ?? "").length + 3),
      ),
    ),
  );
  const body = grid
    .map(
      (r, i) =>
        '<row r="' +
        (i + 1) +
        '" ht="' +
        (i === 2 ? 42 : 21) +
        '" customHeight="1">' +
        r
          .map((v, j) => {
            const ref = String.fromCharCode(65 + j) + (i + 1);
            const style = i === 0 || i === 3 ? 1 : i === 2 ? 2 : 0;
            if (v == null) return "";
            return (
              '<c r="' +
              ref +
              '" s="' +
              style +
              '" ' +
              (typeof v === "number"
                ? "><v>" + v + "</v>"
                : 't="inlineStr"><is><t>' + escape(v) + "</t></is>") +
              "</c>"
            );
          })
          .join("") +
        "</row>",
    )
    .join("");
  const end = String.fromCharCode(64 + columns.length);
  const worksheetXml =
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="4" topLeftCell="A5" state="frozen"/></sheetView></sheetViews><cols>' +
    widths
      .map(
        (w, i) =>
          '<col min="' +
          (i + 1) +
          '" max="' +
          (i + 1) +
          '" width="' +
          w +
          '" customWidth="1"/>',
      )
      .join("") +
    "</cols><sheetData>" +
    body +
    '</sheetData><autoFilter ref="A4:' +
    end +
    grid.length +
    '"/><mergeCells count="3">' +
    [1, 2, 3]
      .map((i) => '<mergeCell ref="A' + i + ":" + end + i + '"/>')
      .join("") +
    "</mergeCells></worksheet>";
  const styles =
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF123B47"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="3"><xf xfId="0"/><xf xfId="0" fontId="1" fillId="2" applyFont="1" applyFill="1"/><xf xfId="0" applyAlignment="1"><alignment wrapText="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
  const xmlEscape = escape;
  const files = {
    "[Content_Types].xml": [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
      '<Default Extension="xml" ContentType="application/xml"/>',
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>',
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
      "</Types>",
    ].join(""),
    "_rels/.rels": [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>',
      "</Relationships>",
    ].join(""),
    "xl/workbook.xml": [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
      "<sheets>",
      `<sheet name="${xmlEscape(sheetName)}" sheetId="1" r:id="rId1"/>`,
      "</sheets>",
      "</workbook>",
    ].join(""),
    "xl/_rels/workbook.xml.rels": [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>',
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>',
      "</Relationships>",
    ].join(""),
    "xl/styles.xml": styles,
    "xl/worksheets/sheet1.xml": worksheetXml,
  };
  return zipSync(
    Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])),
  );
}
