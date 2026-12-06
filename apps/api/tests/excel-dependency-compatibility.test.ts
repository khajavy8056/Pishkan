import { Readable, PassThrough } from 'node:stream';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';

// This fixture was generated with unmodified ExcelJS 4.4 and its original
// transitive dependencies. It contains no real customer/service information.
const legacyFixture = fileURLToPath(new URL('./fixtures/exceljs-4.4-legacy.xlsx', import.meta.url));

describe('ExcelJS dependency overrides', () => {
  it('reads an older workbook and preserves its Persian content, styles, notes, formulas and validation on rewrite', async () => {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await readFile(legacyFixture) as any);
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(['خدمات', 'راهنما']);
    const sheet = workbook.getWorksheet('خدمات')!;
    expect(sheet.getCell('A1').value).toBe('خروجی قدیمی');
    expect(sheet.getCell('A4').value).toBe('old-service');
    expect(sheet.getCell('B4').value).toEqual({ richText: [{ text: 'متن ' }, { text: 'فارسی' }] });
    expect(sheet.getCell('C4').value).toEqual({ text: 'لینک', hyperlink: 'https://example.test/' });
    expect(sheet.getCell('D4').value).toBe('۱٬۲۳۴');
    expect(sheet.getCell('D5').value).toEqual({ formula: '1+2', result: 3 });
    expect(sheet.getCell('D3').note).toBe('baseFee');
    expect(sheet.getCell('B1').isMerged).toBe(true);
    expect(sheet.views[0].rightToLeft).toBe(true);
    expect(sheet.getCell('D4').dataValidation).toMatchObject({ type: 'whole', operator: 'between', formulae: [0, 100] });
    expect(sheet.getCell('D4').fill).toMatchObject({ type: 'pattern', fgColor: { argb: 'FFFDF3D7' } });
    const rewritten = new ExcelJS.Workbook();
    await rewritten.xlsx.load(await workbook.xlsx.writeBuffer() as any);
    expect(rewritten.getWorksheet('خدمات')!.getCell('D5').value).toEqual({ formula: '1+2', result: 3 });
    expect(rewritten.getWorksheet('خدمات')!.getCell('D3').note).toBe('baseFee');
    expect(rewritten.getWorksheet('راهنما')!.getCell('A1').value).toBe('راهنمای قبلی');
  });

  it('reads and writes quoted CSV with the upgraded fast-csv', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = await workbook.csv.read(Readable.from(['name,value\n"سلام, دنیا",123\n']));
    expect(sheet.getRow(2).values).toEqual([, 'سلام, دنیا', 123]);
    const bytes = await workbook.csv.writeBuffer({ sheetName: sheet.name });
    expect(Buffer.from(bytes).toString('utf8')).toContain('"سلام, دنیا",123');
  });

  it('reads XLSX streaming and writes streaming workbooks using the upgraded unzipper', async () => {
    const input = await readFile(legacyFixture);
    const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from([input]), { sharedStrings: 'cache', worksheets: 'emit' });
    const rows: unknown[] = [];
    for await (const sheet of reader) {
      for await (const row of sheet) rows.push(row.getCell(1).value);
    }
    expect(rows).toContain('old-service');
    expect(rows).toContain('راهنمای قبلی');

    const stream = new PassThrough();
    const chunks: Buffer[] = [];
    stream.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    const writer = new ExcelJS.stream.xlsx.WorkbookWriter({ stream, useSharedStrings: true, useStyles: true });
    const sheet = writer.addWorksheet('آزمون');
    sheet.addRow(['خدمت', 123]).commit();
    sheet.commit();
    await writer.commit();
    const roundtrip = new ExcelJS.Workbook();
    await roundtrip.xlsx.load(Buffer.concat(chunks) as any);
    expect(roundtrip.getWorksheet('آزمون')!.getRow(1).values).toEqual([, 'خدمت', 123]);
  });

  it('still writes and reloads extended conditional formatting using uuid', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Formatting');
    sheet.getCell('A1').value = 42;
    sheet.addConditionalFormatting({ ref: 'A1:A1', rules: [{ type: 'dataBar', gradient: false, cfvo: [{ type: 'min' }, { type: 'max' }], color: { argb: 'FF638EC6' } }] });
    const restored = new ExcelJS.Workbook();
    await restored.xlsx.load(await workbook.xlsx.writeBuffer() as any);
    expect(restored.getWorksheet('Formatting')!.getCell('A1').value).toBe(42);
    expect(restored.getWorksheet('Formatting')!.conditionalFormattings).toHaveLength(1);
  });
});
