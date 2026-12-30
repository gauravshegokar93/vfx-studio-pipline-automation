const ExcelJS = require('exceljs');
const PDFDocument = require('pdfkit');

/**
 * Safe CSV cell serialization:
 * - Numeric values preserve exact sign & precision (including negative numbers like -2.77)
 * - Escapes quotes, commas, and newlines per RFC 4180
 */
function escapeCsvCell(val, isNumeric = false) {
  if (val === null || val === undefined) return '';
  if (isNumeric && typeof val === 'number') {
    return Number.isFinite(val) ? String(val) : '';
  }
  let str = String(val);
  // Neutralize Excel formula injection on non-numeric strings starting with =, +, @, \t, \r
  if (!isNumeric && /^[=+@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Format filter summary list into readable string for Excel/PDF banners.
 */
function formatFilterSummary(meta = {}) {
  const parts = [];
  if (meta.window?.availStart && meta.window?.availEnd) {
    const modeLabel = meta.window.availabilityMode === 'full_month' ? 'Full Month' : 'MTD';
    parts.push(`Window: ${meta.window.availStart} to ${meta.window.availEnd} (${modeLabel})`);
  }
  if (meta.filters?.projectId) parts.push(`ProjectID=${meta.filters.projectId}`);
  if (meta.filters?.departmentId) parts.push(`DeptID=${meta.filters.departmentId}`);
  if (meta.filters?.stageId) parts.push(`StageID=${meta.filters.stageId}`);
  if (meta.filters?.sequenceId) parts.push(`SeqID=${meta.filters.sequenceId}`);
  if (meta.filters?.artistId) parts.push(`ArtistID=${meta.filters.artistId}`);
  if (meta.filters?.leadId) parts.push(`LeadID=${meta.filters.leadId}`);
  if (meta.filters?.batch) parts.push(`Batch=${meta.filters.batch}`);
  if (meta.filters?.importBatchId) parts.push(`ImportBatchID=${meta.filters.importBatchId}`);
  if (meta.filters?.shotCode) parts.push(`Shot=${meta.filters.shotCode}`);
  if (meta.filters?.search) parts.push(`Search="${meta.filters.search}"`);
  if (meta.rolePopulation) parts.push(`Population=${meta.rolePopulation}`);
  if (meta.scope) parts.push(`Scope=${meta.scope}`);
  return parts.length > 0 ? parts.join(' | ') : 'All Matching Records (Default Scope)';
}

function buildSafeFilename(reportType, ext) {
  const cleanType = String(reportType || 'report').replace(/[^a-zA-Z0-9_-]/g, '-');
  const cleanExt = String(ext || 'dat').replace(/[^a-zA-Z0-9]/g, '');
  const now = new Date();
  const stamp = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
    '-',
    String(now.getHours()).padStart(2, '0'),
    String(now.getMinutes()).padStart(2, '0')
  ].join('');
  return `sm-rolling-fx-${cleanType}-${stamp}.${cleanExt}`;
}

/**
 * Stream UTF-8 BOM CSV directly to HTTP response / writable stream.
 */
function writeCsvToStream(stream, { columns, rows, totalRow = null }) {
  stream.write('\uFEFF'); // UTF-8 BOM for Excel compatibility
  const headerLine = columns.map((c) => escapeCsvCell(c.header, false)).join(',') + '\r\n';
  stream.write(headerLine);

  const CHUNK_SIZE = 500;
  for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
    const slice = rows.slice(i, i + CHUNK_SIZE);
    let chunkStr = '';
    for (const row of slice) {
      const line = columns
        .map((c) => {
          const v = row[c.key];
          const isNum = c.type === 'number' || c.type === 'daily' || c.type === 'int' || c.type === 'pct';
          return escapeCsvCell(v, isNum);
        })
        .join(',');
      chunkStr += line + '\r\n';
    }
    stream.write(chunkStr);
  }

  if (totalRow) {
    const totLine = columns
      .map((c) => {
        const v = totalRow[c.key];
        const isNum = c.type === 'number' || c.type === 'daily' || c.type === 'int' || c.type === 'pct';
        return escapeCsvCell(v, isNum);
      })
      .join(',');
    stream.write(totLine + '\r\n');
  }
  stream.end();
}

/**
 * Style and stream an ExcelJS workbook with multiple sheets cleanly.
 * Each sheet spec: { name, columns: [{ key, header, type, highlightNegative }], rows, totalRow, notes }
 * Row objects may include optional metadata `_rowKind: 'subtotal' | 'total' | 'normal'`.
 */
async function writeExcelToStream(stream, { title, meta, sheets }) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'SM Rolling FX Pipeline Reporting';
  workbook.created = new Date();

  const generatedStr = new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
  const filterText = formatFilterSummary(meta);

  for (const sheetSpec of sheets) {
    const safeName = String(sheetSpec.name || 'Sheet').slice(0, 31).replace(/[\[\]\*\?\/\\:]/g, '-');
    const ws = workbook.addWorksheet(safeName);
    const cols = sheetSpec.columns || [];
    const colCount = Math.max(1, cols.length);

    // Banner rows (1-3)
    const rTitle = ws.addRow([`${title} — ${sheetSpec.name}`]);
    rTitle.font = { bold: true, size: 14, color: { argb: 'FFFFFFFF' } };
    rTitle.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
    rTitle.height = 24;
    if (colCount > 1) ws.mergeCells(1, 1, 1, colCount);

    const rMeta = ws.addRow([`Generated: ${generatedStr}   |   Filters: ${filterText}`]);
    rMeta.font = { italic: true, size: 10, color: { argb: 'FF334155' } };
    rMeta.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
    if (colCount > 1) ws.mergeCells(2, 1, 2, colCount);

    ws.addRow([]); // Spacer row 3

    // Header row (Row 4)
    const headerRowIdx = 4;
    const headerRow = ws.addRow(cols.map((c) => c.header));
    headerRow.height = 22;
    headerRow.eachCell((cell) => {
      cell.font = { bold: true, size: 10, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF991B1B' } };
      cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
        bottom: { style: 'medium', color: { argb: 'FF475569' } },
        left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
        right: { style: 'thin', color: { argb: 'FFCBD5E1' } }
      };
    });

    // Freeze top 4 rows
    ws.views = [{ state: 'frozen', ySplit: headerRowIdx }];

    // Track column widths cleanly
    const maxWidths = cols.map((c) => String(c.header || '').length + 4);

    const appendFormattedRow = (rowData, rowKind = 'normal') => {
      const vals = cols.map((c) => {
        const v = rowData[c.key];
        return v === undefined ? null : v;
      });
      const excelRow = ws.addRow(vals);
      const isSubtotal = rowKind === 'subtotal';
      const isTotal = rowKind === 'total';

      excelRow.eachCell({ includeEmpty: true }, (cell, colIdx) => {
        const colSpec = cols[colIdx - 1];
        if (!colSpec) return;

        const val = rowData[colSpec.key];
        const strLen = val === null || val === undefined ? 0 : String(val).length;
        if (strLen + 3 > maxWidths[colIdx - 1]) {
          maxWidths[colIdx - 1] = Math.min(44, strLen + 3);
        }

        if (colSpec.type === 'number') {
          cell.numFmt = '#,##0.00';
          cell.alignment = { horizontal: 'right', vertical: 'middle' };
        } else if (colSpec.type === 'daily') {
          cell.numFmt = '#,##0.##';
          cell.alignment = { horizontal: 'right', vertical: 'middle' };
        } else if (colSpec.type === 'int') {
          cell.numFmt = '#,##0';
          cell.alignment = { horizontal: 'right', vertical: 'middle' };
        } else if (colSpec.type === 'pct') {
          cell.numFmt = '0.00"%"';
          cell.alignment = { horizontal: 'right', vertical: 'middle' };
        } else {
          cell.alignment = { horizontal: 'left', vertical: 'middle', wrapText: false };
        }

        const isNegHighlight =
          colSpec.highlightNegative &&
          typeof val === 'number' &&
          Number.isFinite(val) &&
          val < 0;

        if (isTotal) {
          cell.font = { bold: true, size: 10, color: { argb: isNegHighlight ? 'FF991B1B' : 'FF0F172A' } };
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: isNegHighlight ? 'FFFEE2E2' : 'FFE2E8F0' } };
          cell.border = {
            top: { style: 'thin', color: { argb: 'FF475569' } },
            bottom: { style: 'double', color: { argb: 'FF0F172A' } }
          };
        } else if (isSubtotal) {
          cell.font = { bold: true, size: 10, color: { argb: isNegHighlight ? 'FF991B1B' : 'FF1E293B' } };
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: isNegHighlight ? 'FFFEE2E2' : 'FFF1F5F9' } };
          cell.border = {
            top: { style: 'thin', color: { argb: 'FF94A3B8' } },
            bottom: { style: 'thin', color: { argb: 'FF94A3B8' } }
          };
        } else if (isNegHighlight) {
          cell.font = { bold: true, color: { argb: 'FF991B1B' } };
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEE2E2' } };
          cell.border = { bottom: { style: 'hair', color: { argb: 'FFE2E8F0' } } };
        } else {
          cell.border = { bottom: { style: 'hair', color: { argb: 'FFE2E8F0' } } };
        }
      });
    };

    for (const row of sheetSpec.rows || []) {
      appendFormattedRow(row, row._rowKind || 'normal');
    }

    if (sheetSpec.totalRow) {
      appendFormattedRow(sheetSpec.totalRow, 'total');
    }

    if (Array.isArray(sheetSpec.notes) && sheetSpec.notes.length > 0) {
      ws.addRow([]);
      for (const note of sheetSpec.notes) {
        const nr = ws.addRow([note]);
        nr.font = { italic: true, size: 9, color: { argb: 'FF64748B' } };
      }
    }

    // Apply auto-fitted column widths
    cols.forEach((c, idx) => {
      const col = ws.getColumn(idx + 1);
      col.width = Math.max(c.minWidth || 12, Math.min(c.maxWidth || 42, maxWidths[idx]));
    });
  }

  await workbook.xlsx.write(stream);
  if (!stream.writableEnded) {
    stream.end();
  }
}

function formatPdfCellText(val, colSpec) {
  if (val === null || val === undefined || val === '') return '-';
  if (colSpec.type === 'number' && typeof val === 'number') return val.toFixed(2);
  if (colSpec.type === 'daily' && typeof val === 'number') return String(Math.round((val + Number.EPSILON) * 100) / 100);
  if (colSpec.type === 'int' && typeof val === 'number') return String(Math.round(val));
  if (colSpec.type === 'pct' && typeof val === 'number') return `${val.toFixed(2)}%`;
  return String(val);
}

/**
 * Render clean multi-page landscape PDF table using PDFKit with headers, footers, page numbers,
 * subtotals, grand totals, and negative Remaining Bid highlighting.
 */
function writePdfToStream(stream, { title, meta, columns, rows, totalRow = null, notes = [] }) {
  const doc = new PDFDocument({
    size: Array.isArray(columns) && columns.length > 16 ? 'A3' : 'A4',
    layout: 'landscape',
    margins: { top: 36, bottom: 36, left: 28, right: 28 },
    bufferPages: true
  });

  doc.pipe(stream);

  const pageWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
  const startX = doc.page.margins.left;
  const bottomLimit = doc.page.height - doc.page.margins.bottom - 22;
  const generatedStr = new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
  const filterSummary = formatFilterSummary(meta);

  // Normalize column widths proportionally to fit landscape printable width
  const rawWeightSum = columns.reduce((s, c) => s + (c.pdfWeight || 1), 0);
  const colWidths = columns.map((c) => ((c.pdfWeight || 1) / rawWeightSum) * pageWidth);

  const drawPageHeader = () => {
    const topY = doc.page.margins.top;
    doc.save();
    doc.rect(startX, topY, pageWidth, 34).fill('#0F172A');
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(12).text(`SM ROLLING FX — ${title}`, startX + 10, topY + 6, {
      width: pageWidth - 180,
      ellipsis: true
    });
    doc.fillColor('#CBD5E1').font('Helvetica').fontSize(8).text(generatedStr, startX + pageWidth - 165, topY + 9, {
      width: 155,
      align: 'right'
    });
    doc.fillColor('#E2E8F0').font('Helvetica').fontSize(7.5).text(filterSummary, startX + 10, topY + 21, {
      width: pageWidth - 20,
      ellipsis: true
    });
    doc.restore();
    return topY + 42;
  };

  const drawTableHeader = (y) => {
    const h = 20;
    doc.save();
    doc.rect(startX, y, pageWidth, h).fill('#991B1B');
    let x = startX;
    for (let i = 0; i < columns.length; i++) {
      const c = columns[i];
      const w = colWidths[i];
      const align = c.type === 'number' || c.type === 'daily' || c.type === 'int' || c.type === 'pct' ? 'right' : 'left';
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(7.5).text(c.header, x + 4, y + 6, {
        width: w - 8,
        align,
        ellipsis: true,
        lineBreak: false
      });
      x += w;
    }
    doc.restore();
    return y + h;
  };

  let curY = drawPageHeader();
  curY = drawTableHeader(curY);

  const drawDataRow = (rowObj, idx, kind = 'normal') => {
    const rowH = 16;
    if (curY + rowH > bottomLimit) {
      doc.addPage();
      curY = drawPageHeader();
      curY = drawTableHeader(curY);
    }

    const isTotal = kind === 'total';
    const isSubtotal = kind === 'subtotal';
    doc.save();
    if (isTotal) {
      doc.rect(startX, curY, pageWidth, rowH).fill('#E2E8F0');
    } else if (isSubtotal) {
      doc.rect(startX, curY, pageWidth, rowH).fill('#F1F5F9');
    } else if (idx % 2 === 1) {
      doc.rect(startX, curY, pageWidth, rowH).fill('#F8FAFC');
    }

    let x = startX;
    for (let i = 0; i < columns.length; i++) {
      const c = columns[i];
      const w = colWidths[i];
      const rawVal = rowObj[c.key];
      const text = formatPdfCellText(rawVal, c);
      const isNeg = c.highlightNegative && typeof rawVal === 'number' && rawVal < 0;
      const align = c.type === 'number' || c.type === 'daily' || c.type === 'int' || c.type === 'pct' ? 'right' : 'left';

      if (isNeg) {
        doc.rect(x + 1, curY + 1, w - 2, rowH - 2).fill('#FEE2E2');
      }

      doc
        .fillColor(isNeg ? '#991B1B' : '#0F172A')
        .font(isTotal || isSubtotal || isNeg ? 'Helvetica-Bold' : 'Helvetica')
        .fontSize(7)
        .text(text, x + 4, curY + 4, {
          width: w - 8,
          align,
          ellipsis: true,
          lineBreak: false
        });
      x += w;
    }

    doc.moveTo(startX, curY + rowH).lineTo(startX + pageWidth, curY + rowH).lineWidth(isTotal ? 1 : 0.3).strokeColor(isTotal ? '#0F172A' : '#E2E8F0').stroke();
    doc.restore();
    curY += rowH;
  };

  for (let i = 0; i < rows.length; i++) {
    drawDataRow(rows[i], i, rows[i]._rowKind || 'normal');
  }

  if (totalRow) {
    drawDataRow(totalRow, rows.length, 'total');
  }

  if (Array.isArray(notes) && notes.length > 0) {
    curY += 8;
    if (curY + 24 > bottomLimit) {
      doc.addPage();
      curY = drawPageHeader();
    }
    doc.fillColor('#64748B').font('Helvetica-Oblique').fontSize(7);
    for (const n of notes) {
      doc.text(n, startX, curY, { width: pageWidth });
      curY += 11;
    }
  }

  // Stamp footer & "Page X of Y" cleanly across all buffered pages
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    const footerY = doc.page.height - doc.page.margins.bottom + 4;
    doc.save();
    doc.moveTo(startX, footerY - 3).lineTo(startX + pageWidth, footerY - 3).lineWidth(0.5).strokeColor('#CBD5E1').stroke();
    doc.fillColor('#64748B').font('Helvetica').fontSize(7.5).text(
      `VFX Studio Resource & Production Reporting (Read-Only VFX_ERP)`,
      startX,
      footerY,
      { width: pageWidth * 0.65, lineBreak: false }
    );
    doc.text(
      `Page ${i + 1} of ${range.count}`,
      startX + pageWidth * 0.65,
      footerY,
      { width: pageWidth * 0.35, align: 'right', lineBreak: false }
    );
    doc.restore();
  }

  doc.end();
}

module.exports = {
  buildSafeFilename,
  writeCsvToStream,
  writeExcelToStream,
  writePdfToStream
};
