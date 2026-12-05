import {
  AlignmentType, BorderStyle, Document, Packer, PageOrientation, Paragraph, Table, TableCell,
  TableLayoutType, TableRow, TextRun, WidthType, type IBorderOptions,
} from 'docx'
import { paperCellText, paperNumberColumn, type PaperTable } from './paperTable'

const font = { ascii: 'Times New Roman', hAnsi: 'Times New Roman', eastAsia: '宋体' }
const outerRule: IBorderOptions = { style: BorderStyle.SINGLE, color: '000000', size: 12 }
const headerRule: IBorderOptions = { style: BorderStyle.SINGLE, color: '000000', size: 4 }
const noBorder: IBorderOptions = { style: BorderStyle.NONE }
const margin = 1440

function runs(text: string, bold: boolean) {
  // Spreadsheet text may contain control characters that XML 1.0 disallows.
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').split(/\r\n|\r|\n/)
    .map((line, index) => new TextRun({ text: line, font, bold, size: 21, break: index ? 1 : undefined }))
}

export function exportPaperDocument(paper: PaperTable, title: string): Promise<Blob> {
  const landscape = paper.columns.length > 6
  const pageWidth = landscape ? 16838 : 11906
  const contentWidth = pageWidth - 2 * margin
  const baseWidth = Math.floor(contentWidth / paper.columns.length)
  const columnWidths = paper.columns.map((_, index) =>
    baseWidth + (index < contentWidth % paper.columns.length ? 1 : 0))
  const makeRow = (values: string[], header = false) => new TableRow({
    tableHeader: header,
    cantSplit: true,
    children: paper.columns.map((column, index) => new TableCell({
      borders: header ? { bottom: headerRule } : undefined,
      children: [new Paragraph({
        alignment: header ? AlignmentType.CENTER : paperNumberColumn(column) ? AlignmentType.RIGHT : AlignmentType.LEFT,
        spacing: { before: 0, after: 0 },
        children: runs(values[index], header),
      })],
    })),
  })

  const document = new Document({
    title,
    sections: [{
      properties: {
        page: {
          size: { width: 11906, height: 16838, orientation: landscape ? PageOrientation.LANDSCAPE : PageOrientation.PORTRAIT },
          margin: { top: margin, bottom: margin, left: margin, right: margin },
        },
      },
      children: [
        new Paragraph({
          alignment: AlignmentType.CENTER,
          keepNext: true,
          spacing: { after: 140 },
          children: runs(title, true),
        }),
        new Table({
          width: { size: contentWidth, type: WidthType.DXA },
          columnWidths,
          layout: TableLayoutType.FIXED,
          alignment: AlignmentType.CENTER,
          margins: { top: 60, bottom: 60, left: 80, right: 80 },
          borders: {
            top: outerRule, bottom: outerRule, insideHorizontal: noBorder,
            left: noBorder, right: noBorder, insideVertical: noBorder,
          },
          rows: [
            makeRow(paper.columns.map(column => column.label), true),
            ...paper.rows.map(row => makeRow(row.map(paperCellText))),
          ],
        }),
      ],
    }],
  })
  return Packer.toBlob(document)
}
