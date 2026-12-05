import { CFB } from 'xlsx'
import { paperCellText, paperNumberColumn, type PaperTable } from './paperTable'

const documentType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const margin = 1440
const namespaces = {
  word: 'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  package: 'http://schemas.openxmlformats.org/package/2006',
  relationships: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
}
const font = '<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="宋体"/>'
const contentTypes = [
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
  '<Default Extension="xml" ContentType="application/xml"/>',
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>',
  '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>',
].join('')
const relationships = [
  '<Relationship Id="rId1" Type="' + namespaces.relationships + '/officeDocument" Target="word/document.xml"/>',
  '<Relationship Id="rId2" Type="' + namespaces.package + '/relationships/metadata/core-properties" Target="docProps/core.xml"/>',
].join('')

function xmlText(text: string) {
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function border(side: string, weight?: number) {
  return '<w:' + side + (weight === undefined
    ? ' w:val="none"/>'
    : ' w:val="single" w:sz="' + weight + '" w:color="000000"/>')
}

function paragraph(text: string, alignment: 'left' | 'center' | 'right', bold = false, caption = false) {
  const content = xmlText(text).split(/\r\n|\r|\n/)
    .map(line => '<w:t xml:space="preserve">' + line + '</w:t>').join('<w:br/>')
  const properties = (caption ? '<w:keepNext/>' : '') +
    '<w:spacing w:before="0" w:after="' + (caption ? 140 : 0) + '"/><w:jc w:val="' + alignment + '"/>'
  return '<w:p><w:pPr>' + properties + '</w:pPr><w:r><w:rPr>' + font +
    (bold ? '<w:b/>' : '') + '<w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr>' + content + '</w:r></w:p>'
}

function tableXml(paper: PaperTable, width: number) {
  const baseWidth = Math.floor(width / paper.columns.length)
  const widths = paper.columns.map((_, index) => baseWidth + (index < width % paper.columns.length ? 1 : 0))
  const grid = widths.map(value => '<w:gridCol w:w="' + value + '"/>').join('')
  const rules = [border('top', 12), border('left'), border('bottom', 12), border('right'), border('insideH'), border('insideV')].join('')
  const properties = '<w:tblW w:w="' + width + '" w:type="dxa"/><w:jc w:val="center"/><w:tblBorders>' + rules +
    '</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="60" w:type="dxa"/>' +
    '<w:left w:w="80" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar>'

  function row(values: string[], header = false) {
    const rowProperties = '<w:trPr><w:cantSplit/>' + (header ? '<w:tblHeader/>' : '') + '</w:trPr>'
    const cells = paper.columns.map((column, index) => {
      const cellProperties = '<w:tcW w:w="' + widths[index] + '" w:type="dxa"/>' +
        (header ? '<w:tcBorders>' + border('bottom', 4) + '</w:tcBorders>' : '')
      const alignment = header ? 'center' : paperNumberColumn(column) ? 'right' : 'left'
      return '<w:tc><w:tcPr>' + cellProperties + '</w:tcPr>' + paragraph(values[index], alignment, header) + '</w:tc>'
    })
    return '<w:tr>' + rowProperties + cells.join('') + '</w:tr>'
  }

  const heading = row(paper.columns.map(column => column.label), true)
  const rows = paper.rows.map(values => row(values.map(paperCellText))).join('')
  return '<w:tbl><w:tblPr>' + properties + '</w:tblPr><w:tblGrid>' + grid + '</w:tblGrid>' + heading + rows + '</w:tbl>'
}

export function exportPaperDocument(paper: PaperTable, title: string): Blob {
  const landscape = paper.columns.length > 6
  const width = landscape ? 16838 : 11906
  const height = landscape ? 11906 : 16838
  const section = '<w:sectPr><w:pgSz w:w="' + width + '" w:h="' + height + '" w:orient="' +
    (landscape ? 'landscape' : 'portrait') + '"/><w:pgMar w:top="' + margin + '" w:right="' + margin +
    '" w:bottom="' + margin + '" w:left="' + margin + '" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>'
  const document = '<w:document xmlns:w="' + namespaces.word + '"><w:body>' + paragraph(title, 'center', true, true) +
    tableXml(paper, width - 2 * margin) + section + '</w:body></w:document>'
  const coreProperties = '<cp:coreProperties xmlns:cp="' + namespaces.package +
    '/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>' + xmlText(title) + '</dc:title></cp:coreProperties>'

  // Reuse SheetJS's ZIP backend to package the standard Word Open XML parts.
  const encoder = new TextEncoder()
  const archive = CFB.utils.cfb_new()
  const parts = {
    '[Content_Types].xml': '<Types xmlns="' + namespaces.package + '/content-types">' + contentTypes + '</Types>',
    '_rels/.rels': '<Relationships xmlns="' + namespaces.package + '/relationships">' + relationships + '</Relationships>',
    'docProps/core.xml': coreProperties,
    'word/document.xml': document,
  }
  for (const [path, xml] of Object.entries(parts)) {
    CFB.utils.cfb_add(archive, path, encoder.encode('<?xml version="1.0" encoding="UTF-8"?>' + xml))
  }
  const bytes = CFB.write(archive, { type: 'array', fileType: 'zip', compression: true }) as Uint8Array<ArrayBuffer>
  return new Blob([bytes], { type: documentType })
}
