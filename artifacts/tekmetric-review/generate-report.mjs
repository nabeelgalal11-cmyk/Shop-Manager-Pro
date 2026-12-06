import { jsPDF } from "jspdf";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { pages, sources } from "./report-data.mjs";

// One layout model drives the PDF and the React HTML page preview.
const root = dirname(fileURLToPath(import.meta.url));
const output = resolve(root, "../../generated-artifacts/tekmetric-review");
const publicDir = resolve(root, "public");
mkdirSync(output, { recursive: true });
mkdirSync(publicDir, { recursive: true });
const doc = new jsPDF({ unit: "pt", format: "letter", compress: true });
doc.setProperties({ title: "Tekmetric vs 915motors - Feature Gap Review", author: "915motors | Research review" });
const W = 612, H = 792, M = 36, BOTTOM = 737;
const ink = "#172F3C", teal = "#087F84", muted = "#506471", rule = "#D9E3E5";
const layouts = [];
let ops = [], cursor = 0, contentCount = 0;
function text(value, x, y, size = 10, bold = false, color = ink, url) {
  doc.setFont("helvetica", bold ? "bold" : "normal").setFontSize(size).setTextColor(color);
  doc.text(value, x, y);
  if (url) doc.link(x, y - size, Math.min(W - M - x, doc.getTextWidth(value)), size + 3, { url });
  ops.push({ type: "text", text: value, x, y, size, bold, color,
    width: doc.getTextWidth(value), ...(url ? { url } : {}) });
}
function rect(x, y, w, h, color) {
  doc.setFillColor(color).rect(x, y, w, h, "F");
  ops.push({ type: "rect", x, y, w, h, color });
}
function start(page, continuation = false) {
  if (layouts.length) doc.addPage();
  ops = [];
  layouts.push({ title: page.title + (continuation ? " (continued)" : ""), ops });
  rect(0, 0, W, 9, teal);
  text("915MOTORS / PRODUCT REVIEW", M, 31, 8, true, teal);
  text("RESEARCH SNAPSHOT / DECEMBER 2026", 360, 31, 7.5, false, muted);
  text(page.kicker, M, 64, 8.5, true, teal);
  const title = doc.setFont("helvetica", "bold").setFontSize(25).splitTextToSize(page.title, W - M * 2);
  cursor = 98;
  for (const line of title) { text(line, M, cursor, 25, true); cursor += 29; }
  const subtitle = doc.setFont("helvetica", "normal").setFontSize(9.5).splitTextToSize(page.subtitle, W - M * 2);
  for (const line of subtitle) { text(line, M, cursor + 4, 9.5, false, muted); cursor += 12; }
  rect(M, cursor + 15, W - M * 2, 1, rule);
  cursor += 38;
  contentCount = 0;
}
for (const page of pages) {
  start(page);
  if (page.matrix) {
    rect(M, cursor - 11, W - M * 2, 24, ink);
    text("CAPABILITY", M + 8, cursor + 4, 8, true, "#FFFFFF");
    text("TEKMETRIC", 304, cursor + 4, 8, true, "#FFFFFF");
    text("915MOTORS", 440, cursor + 4, 8, true, "#FFFFFF");
    cursor += 27;
    page.matrix.forEach((row, index) => {
      const columns = [M + 8, 304, 440];
      if (index % 2 === 0) rect(M, cursor - 10, W - M * 2, 28, "#EDF5F4");
      row.forEach((value, column) => {
        const statusColor = value.startsWith("Not found") ? "#B33E35"
          : value.startsWith("Partial") || value.startsWith("Export") ? "#946000" : teal;
        text(value, columns[column], cursor + 5, 8.6, column === 2, column === 2 ? statusColor : ink);
      });
      cursor += 28;
    });
    cursor += 15;
    contentCount++;
  }
  for (const section of page.sections) {
    const size = section.url ? 8.6 : 10;
    const heading = doc.setFont("helvetica", "bold").setFontSize(11).splitTextToSize(section.title, W - M * 2);
    const lines = doc.setFont("helvetica", "normal").setFontSize(size).splitTextToSize(section.body, W - M * 2);
    const needed = heading.length * 14 + lines.length * 13.3 + 18;
    // Sections are kept together when possible. A long section is split linewise.
    if (cursor + needed > BOTTOM && contentCount > 0) start(page, true);
    for (const line of heading) { text(line, M, cursor, 11, true, teal); cursor += 14; }
    cursor += 2;
    for (const line of lines) {
      if (cursor > BOTTOM - 10) start(page, true);
      text(line, M, cursor, size, false, section.url ? teal : ink, section.url);
      cursor += 13.3;
    }
    cursor += 16;
    contentCount++;
  }
}
// Footer drawing never touches the tracked content cursor.
layouts.forEach((page, i) => {
  doc.setPage(i + 1);
  ops = page.ops;
  rect(M, 755, W - M * 2, 1, rule);
  text("Official documentation + workspace inspection. Not a live product audit.", M, 771, 7.3, false, muted);
  text(`${i + 1} / ${layouts.length}`, 548, 771, 8, true, teal);
});
const pdfPath = resolve(output, "tekmetric-vs-915motors.pdf");
doc.save(pdfPath);
// Small report PDF is needed by the read-only preview, not a large build artifact.
writeFileSync(resolve(publicDir, "tekmetric-vs-915motors.pdf"), Buffer.from(doc.output("arraybuffer")));
writeFileSync(resolve(publicDir, "report-layout.json"), JSON.stringify({
  title: "Tekmetric vs 915motors",
  subtitle: "Which advantages are missing from your shop app?",
  width: W, height: H, pages: layouts,
  sources: sources.map(([title, url], i) => ({ id: i + 1, title, url })),
}));
for (const [index, page] of layouts.entries()) {
  const bodyOps = page.ops.filter(op => op.type === "text" && op.y > 150 && op.y < 740);
  if (!bodyOps.length) throw new Error(`Blank content page ${index + 1}`);
}
console.log(JSON.stringify({ pdfPath, pages: layouts.length, bytes: doc.output("arraybuffer").byteLength,
  titles: layouts.map(p => p.title) }, null, 2));
