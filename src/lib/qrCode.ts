// QR codes for an exact link, as an SVG string or a PNG blob.
//
// 1 West's portal offers QR downloads, but only for the two PLAIN links —
// "A link with tracking added needs its own QR code." So we draw our own, from
// the same string the copy button copies.
//
// Library: qrcode-generator (Kazuhiko Arase's reference implementation, MIT,
// zero dependencies). It gives us the module grid; the SVG and PNG are drawn
// here so both downloads are the same grid at any size.
import qrcode from "qrcode-generator";

/** Quiet zone, in modules. The QR spec asks for 4. */
const QUIET = 4;

export interface QrGrid {
  /** Modules per side, not counting the quiet zone. */
  count: number;
  isDark: (row: number, col: number) => boolean;
}

/** Error correction M (~15%): right for a link printed on a flyer or shown on a screen. */
export function qrGrid(text: string): QrGrid {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  return { count: qr.getModuleCount(), isDark: (r, c) => qr.isDark(r, c) };
}

/** One path, one rect per dark run. Always black on white: a QR code is not themed. */
export function qrSvg(text: string, pixelSize = 512): string {
  const { count, isDark } = qrGrid(text);
  const side = count + QUIET * 2;
  let d = "";
  for (let r = 0; r < count; r++) {
    let c = 0;
    while (c < count) {
      if (!isDark(r, c)) {
        c++;
        continue;
      }
      let run = 1;
      while (c + run < count && isDark(r, c + run)) run++;
      d += `M${c + QUIET} ${r + QUIET}h${run}v1h-${run}z`;
      c += run;
    }
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${side} ${side}" width="${pixelSize}" height="${pixelSize}" shape-rendering="crispEdges">` +
    `<rect width="${side}" height="${side}" fill="#ffffff"/><path d="${d}" fill="#000000"/></svg>`
  );
}

/** PNG at a whole number of pixels per module, so edges stay sharp in print. */
export function qrPngBlob(text: string, minPixelSize = 1024): Promise<Blob> {
  const { count, isDark } = qrGrid(text);
  const side = count + QUIET * 2;
  const scale = Math.max(1, Math.ceil(minPixelSize / side));
  const canvas = document.createElement("canvas");
  canvas.width = side * scale;
  canvas.height = side * scale;
  const ctx = canvas.getContext("2d");
  if (!ctx) return Promise.reject(new Error("This browser could not draw the QR code."));
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#000000";
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (isDark(r, c)) ctx.fillRect((c + QUIET) * scale, (r + QUIET) * scale, scale, scale);
    }
  }
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("This browser could not export the QR code."))), "image/png");
  });
}

export function downloadBlob(blob: Blob, filename: string): void {
  const href = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = href;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}
