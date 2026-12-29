import { join } from "node:path";
import PDFDocument from "pdfkit";
import { displayDate } from "../telegram/daily-plan";
import { compact, type ProductionReport } from "./production-report";

const ink = "#163342";
const muted = "#4E6875";
const accent = "#176873";
const paper = "#F2F6F7";
const line = "#DCE7EA";
const margin = 44;
const pageBottom = 779;
const statusNames = {
  TODO: "К выполнению", BACKLOG: "К выполнению", IN_PROGRESS: "В работе", REVIEW: "На проверке",
  BLOCKED: "Заблокирована", DONE: "Выполнена", CANCELLED: "Отменена", UNCONFIRMED: "Статус не подтверждён",
};

function registerFonts(doc: PDFKit.PDFDocument) {
  const [regular, bold] = process.platform === "win32"
    ? [join(process.env.WINDIR ?? "C:\\Windows", "Fonts", "arial.ttf"), join(process.env.WINDIR ?? "C:\\Windows", "Fonts", "arialbd.ttf")]
    : process.platform === "darwin"
      ? ["/System/Library/Fonts/Supplemental/Arial.ttf", "/System/Library/Fonts/Supplemental/Arial Bold.ttf"]
      : ["/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"];
  doc.registerFont("Body", regular).registerFont("Bold", bold);
}

function drawReport(doc: PDFKit.PDFDocument, report: ProductionReport) {
  registerFonts(doc);
  const width = 595.28 - 2 * margin;
  const period = `${displayDate(report.from)} - ${displayDate(report.to)}`;
  let page = 0;
  let y = margin;
  let section = "";

  const header = (continuation = false) => {
    doc.addPage();
    page++;
    doc.font("Bold").fontSize(9).fillColor(accent).text(compact(report.area, 80), margin, 28, { lineBreak: false });
    doc.rect(margin, 43, width, 1).fill(line);
    doc.font("Body").fontSize(8).fillColor(muted).text(period, margin, 806, { lineBreak: false });
    doc.font("Bold").text(`ORDEXA  /  ${page}`, 487, 806, { lineBreak: false });
    y = 55;
    if (continuation && section) {
      doc.font("Bold").fontSize(10).fillColor(accent).text(section, margin, y, { width });
      y = doc.y + 9;
    }
  };
  const need = (height: number) => { if (y + height > pageBottom) header(); };
  const text = (value: string, size: number, bold: boolean, gap: number, color = ink) => {
    doc.font(bold ? "Bold" : "Body").fontSize(size);
    need(doc.heightOfString(value, { width, lineGap: 2 }) + gap);
    doc.font(bold ? "Bold" : "Body").fontSize(size).fillColor(color);
    doc.text(value, margin, y, { width, lineGap: 2 });
    y = doc.y + gap;
  };

  const columns = [width * .235, width * .58, width * .185];
  const cellOptions = (index: number) => ({ width: columns[index] - 16, lineGap: 2 });
  const rowHeight = (cells: string[], bold: boolean) => {
    doc.font(bold ? "Bold" : "Body").fontSize(9);
    return Math.max(...cells.map((value, i) => doc.heightOfString(value, cellOptions(i)))) + 13;
  };
  const drawRow = (cells: string[], height: number, heading: boolean, alternate = false) => {
    doc.rect(margin, y, width, height).fill(heading ? ink : alternate ? paper : "#FFFFFF");
    doc.rect(margin, y + height, width, 0.65).fill(line);
    doc.font(heading ? "Bold" : "Body").fontSize(9).fillColor(heading ? "#FFFFFF" : ink);
    let x = margin;
    cells.forEach((value, index) => {
      doc.text(value, x + 8, y + 6, cellOptions(index));
      x += columns[index];
    });
    y += height;
  };

  const table = (title: string, rows: ProductionReport["done"], empty?: string) => {
    if (!rows.length && !empty) return;
    section = title;
    if (!rows.length) {
      need(38);
      text(title, 14, true, 4);
      text(empty!, 9, false, 15, muted);
      return;
    }
    const headers = ["Дата и основание", "Задача и результат", "Статус"];
    const headerHeight = rowHeight(headers, true);
    const cells = rows.map(row => {
      const sourceDate = row.number !== undefined ? (row.planned ? "План" : "Учёт") : "Поручение";
      const dates = [
        row.assignedOn ? `${sourceDate} ${displayDate(row.assignedOn)}` : "",
        row.updatedOn ? `${row.status === "DONE" ? "Подтверждено" : "Отметка"} ${displayDate(row.updatedOn)}` : "",
      ].filter(Boolean).join("\n");
      const name = `${row.number === undefined ? "" : `#${row.number}  `}${row.title}`;
      return [dates, [name, row.outcome].filter(Boolean).join("\n"), statusNames[row.status]];
    });
    need(35 + headerHeight + rowHeight(cells[0], false));
    text(title, 14, true, 6);
    drawRow(headers, headerHeight, true);
    for (const [index, cell] of cells.entries()) {
      const height = rowHeight(cell, false);
      if (y + height > pageBottom) {
        header(true);
        drawRow(headers, headerHeight, true);
      }
      drawRow(cell, height, false, index % 2 === 0);
    }
    y += 14;
  };

  header();
  text("ОТЧЁТ О ВЫПОЛНЕНИИ ЗАДАЧ", 23, true, 4);
  text(`Отчётный период  ${period}`, 11, false, 16, muted);
  text("Итоги за период", 14, true, 6);
  const metrics = [
    ["Всего задач", report.done.length + report.open.length + report.cancelled.length],
    ["Выполнено", report.done.length],
    ["Открыто", report.open.length],
    ["Отменено", report.cancelled.length],
  ] as const;
  const tileWidth = width / metrics.length;
  metrics.forEach(([label, count], i) => {
    const x = margin + tileWidth * i;
    doc.rect(x, y, tileWidth - 4, 48).fill(paper);
    doc.font("Bold").fontSize(19).fillColor(ink).text(String(count), x + 10, y + 6, { lineBreak: false });
    doc.font("Body").fontSize(9).fillColor(muted).text(label, x + 10, y + 30, { lineBreak: false });
  });
  y += 59;
  if (report.plan.count) text(`План Ordexa  ${report.plan.done} из ${report.plan.count} задач выполнено.`, 9, false, 6);
  if (report.additional.length) {
    text(`Выполненных работ без зафиксированного поручения  ${report.additional.length}.`, 9, false, 6);
  }
  text(report.registeredCount
    ? "Задачи с номером приведены по состоянию в Ordexa на момент формирования. Остальные позиции подтверждены записями за период."
    : "Сведения о поручениях и результатах восстановлены по записям за период.", 8.5, false, 10, muted);
  if (report.unreconciledBatches) {
    text("Часть записей за период не удалось обработать. Реестр по сообщениям может быть неполным.", 8.5, false, 10, muted);
  }
  table("Выполненные задачи", report.done, "Подтверждённых выполненных задач за период нет.");
  table("Открытые задачи", report.open, "Открытых задач в реестре нет.");
  table("Отменённые задачи", report.cancelled);
  table("Выполненные работы без зафиксированного поручения", report.additional);
}

export async function renderProductionPdf(report: ProductionReport): Promise<Buffer> {
  const doc = new PDFDocument({ size: "A4", margin, autoFirstPage: false, info: { Title: "Отчёт о выполнении задач", Author: "Ordexa" } });
  const chunks: Buffer[] = [];
  return new Promise((resolve, reject) => {
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.once("error", reject);
    doc.once("end", () => resolve(Buffer.concat(chunks)));
    try {
      drawReport(doc, report);
      doc.end();
    } catch (error) {
      doc.destroy();
      reject(error);
    }
  });
}
