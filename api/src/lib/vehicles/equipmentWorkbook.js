async function workbookCsv(base64) {
  if (typeof base64 !== "string" || base64.length > 2700000) throw Error("File too large");
  const bytes = Buffer.from(base64,"base64");
  const end = bytes.lastIndexOf(Buffer.from([80,75,5,6]));
  if (end < 0 || bytes.length > 2000000) throw Error("Invalid workbook");
  const entries = bytes.readUInt16LE(end+10);
  let offset = bytes.readUInt32LE(end+16), size = 0;
  if (entries > 200) throw Error("Workbook too complex");
  for (let i=0;i<entries;i++) {
    if (bytes.readUInt32LE(offset)!==0x02014b50) throw Error("Invalid workbook");
    size += bytes.readUInt32LE(offset+24);
    if (size>16000000) throw Error("Workbook too large");
    offset += 46+bytes.readUInt16LE(offset+28)+bytes.readUInt16LE(offset+30)+bytes.readUInt16LE(offset+32);
  }
  const workbook = new (require("exceljs").Workbook)();
  await workbook.xlsx.load(bytes);
  const sheet = workbook.worksheets[0];
  if (!sheet || sheet.rowCount>2001 || sheet.columnCount>32) throw Error("Invalid worksheet");
  const rows = [];
  sheet.eachRow(row=>{
    const fields = [];
    for(let i=1;i<=sheet.columnCount;i++) {
      const cell = row.getCell(i);
      if (cell.formula) throw Error("Use plain values");
      fields.push('"'+cell.text.replaceAll('"','""')+'"');
    }
    rows.push(fields.join(","));
  });
  return rows.join("\n");
}
module.exports = { workbookCsv };
