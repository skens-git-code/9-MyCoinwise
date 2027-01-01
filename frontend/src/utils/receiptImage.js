/* —————————————————————————————————————
 * Unified Signature Receipt Rendering Engine (Single Source of Truth)
 * Produces pixel-accurate 3x Retina PNG, Clipboard Image, Native Share File,
 * and Receipt-Sized PDF matching the on-screen MyCoinwise Signature Receipt.
 * ————————————————————————————————————— */

const ZERO_DECIMAL_CURRENCIES = new Set(['JPY', 'KRW', 'VND', 'CLP', 'ISK']);
const THREE_DECIMAL_CURRENCIES = new Set(['BHD', 'KWD', 'OMR', 'JOD', 'TND']);

export const RECEIPT_EXPORT_WIDTH = 420;
export const RECEIPT_EXPORT_SCALE = 3; // 3x retina = 1260px wide crisp PNG & PDF
const MAX_CACHE_ENTRIES = 12;

const receiptAssetCache = new Map();

/** Clear cached receipt images (call on logout / user switch). */
export const clearReceiptImageCache = () => {
  receiptAssetCache.clear();
};

/** Return ISO 4217 minor-unit decimal places for a currency code. */
export const getCurrencyDecimals = (currency = 'INR') => {
  const code = String(currency || 'INR').toUpperCase();
  if (ZERO_DECIMAL_CURRENCIES.has(code)) return 0;
  if (THREE_DECIMAL_CURRENCIES.has(code)) return 3;
  return 2;
};

/** Sanitize a transaction reference for safe cross-platform file names. */
export const sanitizeReceiptFileName = (rawRef, ext = 'png') => {
  const cleaned = String(rawRef || 'receipt')
    .trim()
    .replace(/[^\w.-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return `MyCoinwise_Receipt_${cleaned || 'record'}.${ext}`;
};

/** Wrap text onto multiple lines constrained to maxWidth. */
const wrapLines = (ctx, text, maxWidth, maxLines = 4) => {
  const raw = String(text || '').trim();
  if (!raw) return [];
  const words = raw.split(/\s+/);
  const lines = [];
  let line = '';
  for (let i = 0; i < words.length; i += 1) {
    const candidate = line ? `${line} ${words[i]}` : words[i];
    if (ctx.measureText(candidate).width <= maxWidth) {
      line = candidate;
    } else {
      if (line) lines.push(line);
      if (lines.length === maxLines - 1) {
        let tail = words.slice(i).join(' ');
        while (tail.length > 1 && ctx.measureText(`${tail}…`).width > maxWidth) {
          tail = tail.slice(0, -1);
        }
        lines.push(tail.length < words.slice(i).join(' ').length ? `${tail}…` : tail);
        return lines;
      }
      line = words[i];
    }
  }
  if (line) lines.push(line);
  return lines;
};

/** Draw a rounded rectangle path. */
const roundRect = (ctx, x, y, w, h, r) => {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
};

/** Draw the original CoinwiseMark double-chevron brand logo (20×18 logical px). */
const drawCoinwiseMarkCanvas = (ctx, x, y, size = 20, color = '#101010') => {
  // Original SVG viewBox: 0 0 680 600
  const sx = size / 680;
  const sy = (size * 0.882) / 600;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(sx, sy);
  ctx.fillStyle = color;

  // Left chevron
  ctx.beginPath();
  ctx.moveTo(270, 50);
  ctx.lineTo(185, 50);
  ctx.lineTo(30, 300);
  ctx.lineTo(185, 550);
  ctx.lineTo(270, 550);
  ctx.lineTo(115, 300);
  ctx.closePath();
  ctx.fill();

  // Right chevron
  ctx.beginPath();
  ctx.moveTo(455, 50);
  ctx.lineTo(370, 50);
  ctx.lineTo(215, 300);
  ctx.lineTo(370, 550);
  ctx.lineTo(455, 550);
  ctx.lineTo(300, 300);
  ctx.closePath();
  ctx.fill();

  ctx.restore();
};

/** Draw crisp transaction direction arrow matching Lucide ArrowUpRight / ArrowDownLeft. */
const drawDirectionArrow = (ctx, x, y, size = 34, isIncome = false, color = '#101010') => {
  ctx.save();
  ctx.translate(x, y);
  ctx.strokeStyle = color;
  ctx.lineWidth = 3.2;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const pad = size * 0.2;
  if (isIncome) {
    // ArrowUpRight: bottom-left -> top-right
    ctx.beginPath();
    ctx.moveTo(pad, size - pad);
    ctx.lineTo(size - pad, pad);
    ctx.moveTo(size * 0.36, pad);
    ctx.lineTo(size - pad, pad);
    ctx.lineTo(size - pad, size * 0.64);
    ctx.stroke();
  } else {
    // ArrowDownLeft: top-right -> bottom-left
    ctx.beginPath();
    ctx.moveTo(size - pad, pad);
    ctx.lineTo(pad, size - pad);
    ctx.moveTo(pad, size * 0.36);
    ctx.lineTo(pad, size - pad);
    ctx.lineTo(size * 0.64, size - pad);
    ctx.stroke();
  }
  ctx.restore();
};

/** Format amount safely honoring 0-decimal and 3-decimal ISO currencies. */
export const formatReceiptAmount = (amount, currency = 'INR', symbol = '', locale = 'en-IN') => {
  const code = String(currency || 'INR').toUpperCase();
  const decimals = getCurrencyDecimals(code);
  const num = Math.abs(Number(amount) || 0);
  const formatted = num.toLocaleString(locale, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  return `${symbol || code + ' '}${formatted}`;
};

/** Privacy-conscious plain-text summary for share fallback (no internal DB IDs). */
export const buildReceiptShareText = ({
  flowLabel,
  formattedSignedAmount,
  payee,
  category,
  payMethod,
  dateLabel,
  refId,
}) => {
  const parts = [
    `MyCoinwise Receipt`,
    `${flowLabel}: ${formattedSignedAmount}`,
    payee ? `Party: ${payee}` : null,
    category ? `Category: ${category}${payMethod ? ` · ${payMethod}` : ''}` : null,
    dateLabel ? `Date: ${dateLabel}` : null,
    refId ? `Ref: ${refId}` : null,
  ].filter(Boolean);
  return parts.join('\n');
};

/** Build a deterministic cache key from normalized receipt data + theme. */
const buildCacheKey = (descriptor) => JSON.stringify({
  flowLabel: descriptor.flowLabel,
  tone: descriptor.tone,
  isIncome: descriptor.isIncome,
  formattedSignedAmount: descriptor.formattedSignedAmount,
  payee: descriptor.payee,
  category: descriptor.category,
  payMethod: descriptor.payMethod,
  dayNum: descriptor.dayNum,
  monthName: descriptor.monthName,
  yearWeekday: descriptor.yearWeekday,
  sourceAccount: descriptor.sourceAccount,
  sourceLabel: descriptor.sourceLabel,
  budgetLink: descriptor.budgetLink,
  note: descriptor.note,
  tags: descriptor.tags,
  refId: descriptor.refId,
  recordIdx: descriptor.recordIdx,
  darkMode: Boolean(descriptor.darkMode),
});

/**
 * Generates (or returns cached) 3x Retina PNG asset for the Signature Receipt.
 * Visual geometry mirrors `.tx-ticket-card.sig-receipt` 1:1.
 */
export async function generateReceiptAsset(descriptor = {}) {
  const {
    flowLabel = 'Outgoing / Expense',
    tone = 'lime',
    isIncome = false,
    formattedSignedAmount = '',
    payee = '',
    category = 'Uncategorized',
    payMethod = 'UPI',
    dayNum = '--',
    monthName = '',
    yearWeekday = '',
    sourceAccount = '',
    sourceLabel = 'SOURCE ACCOUNT',
    budgetLink = '',
    note = '',
    tags = [],
    refId = 'RECORD',
    recordIdx = '01',
    darkMode = false,
  } = descriptor;

  if (typeof document === 'undefined') {
    throw new Error('Canvas is unavailable outside a browser environment.');
  }

  const cacheKey = buildCacheKey(descriptor);
  if (receiptAssetCache.has(cacheKey)) {
    return receiptAssetCache.get(cacheKey);
  }

  // Wait for custom Google Fonts so Space Grotesk / Inter / Fira Code render crisply
  if (typeof document.fonts !== 'undefined' && document.fonts?.ready) {
    try {
      await Promise.race([
        document.fonts.ready,
        new Promise((r) => setTimeout(r, 800)),
      ]);
    } catch { /* continue with system fallback */ }
  }

  const W = RECEIPT_EXPORT_WIDTH;
  const PAD = 22;
  const INNER_W = W - PAD * 2;
  const SCALE = RECEIPT_EXPORT_SCALE;

  const palette = darkMode
    ? {
      bg: '#090909',
      border: 'rgba(255,255,255,0.12)',
      grid: 'rgba(128,128,128,0.08)',
      text: '#f8fafc',
      muted: '#a1a1aa',
      divider: 'rgba(255,255,255,0.11)',
      accentText: '#dafc88',
      dateAccent: '#a99af5',
      chipBg: '#18181b',
      chipBorder: 'rgba(255,255,255,0.12)',
      chipText: '#f4f4f5',
    }
    : {
      bg: '#ffffff',
      border: '#e4e4e7',
      grid: 'rgba(128,128,128,0.08)',
      text: '#101010',
      muted: '#52525b',
      divider: '#e4e4e7',
      accentText: '#047857',
      dateAccent: '#5b21b6',
      chipBg: '#f4f4f5',
      chipBorder: '#e4e4e7',
      chipText: '#18181b',
    };

  const heroColors = {
    lime: '#d8ff78',
    lavender: '#b3a2ff',
    teal: '#67dcc3',
    amber: '#ffd18a',
    rose: '#fb7185',
  };
  const heroBg = heroColors[tone] || heroColors.lime;

  const measureCanvas = document.createElement('canvas');
  const mctx = measureCanvas.getContext('2d');
  if (!mctx) throw new Error('Canvas 2D context is unavailable.');

  const fontHead = "'Space Grotesk', 'Inter', -apple-system, BlinkMacSystemFont, sans-serif";
  const fontMono = "'Fira Code', ui-monospace, SFMono-Regular, Menlo, monospace";

  mctx.font = `800 22px ${fontHead}`;
  const payeeLines = wrapLines(mctx, payee || category, INNER_W - 46, 3);
  mctx.font = `700 15px ${fontHead}`;
  const noteLines = note ? wrapLines(mctx, note, INNER_W, 5) : [];
  const sourceLines = sourceAccount ? wrapLines(mctx, sourceAccount, INNER_W, 2) : [];
  const cleanTags = Array.isArray(tags) ? tags.filter(Boolean).slice(0, 10) : [];

  // Calculate wrapped tag row count
  let tagRows = 0;
  if (cleanTags.length > 0) {
    mctx.font = `600 11.5px ${fontHead}`;
    let rx = 0;
    tagRows = 1;
    for (const tg of cleanTags) {
      const tw = mctx.measureText(`#${tg}`).width + 20;
      if (rx > 0 && rx + tw > INNER_W) {
        tagRows += 1;
        rx = tw + 6;
      } else {
        rx += tw + 6;
      }
    }
  }

  const heroH = 198 + Math.max(0, payeeLines.length - 1) * 26;
  let bodyH = 22 + 20 + 62 + 20; // top pad + eyebrow + date/pay row + rule
  if (sourceLines.length) bodyH += 16 + sourceLines.length * 21 + 20;
  if (budgetLink) bodyH += 36;
  if (noteLines.length) bodyH += 16 + noteLines.length * 21 + 20;
  if (tagRows > 0) bodyH += 18 + tagRows * 30 + 18;
  bodyH += 56; // reference row
  bodyH += 42; // personal record footer

  const H = heroH + bodyH;

  const canvas = document.createElement('canvas');
  canvas.width = W * SCALE;
  canvas.height = H * SCALE;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Failed to initialize receipt canvas.');
  ctx.scale(SCALE, SCALE);

  // Outer rounded card clip matching .sig-receipt border-radius: 26px
  roundRect(ctx, 0, 0, W, H, 26);
  ctx.save();
  ctx.clip();

  // Body surface + 24px architectural grid
  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = palette.grid;
  ctx.lineWidth = 1;
  for (let gx = 24; gx < W; gx += 24) {
    ctx.beginPath();
    ctx.moveTo(gx, heroH);
    ctx.lineTo(gx, H);
    ctx.stroke();
  }
  for (let gy = heroH + 24; gy < H; gy += 24) {
    ctx.beginPath();
    ctx.moveTo(0, gy);
    ctx.lineTo(W, gy);
    ctx.stroke();
  }

  // Sculptural diagonal-cut hero polygon matching clip-path on .sig-hero
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(W, 0);
  ctx.lineTo(W, heroH - 30);
  ctx.lineTo(W - 34, heroH);
  ctx.lineTo(0, heroH);
  ctx.closePath();
  ctx.fillStyle = heroBg;
  ctx.fill();
  ctx.clip();

  // Original concentric decorative rings
  ctx.strokeStyle = 'rgba(16,16,16,0.08)';
  ctx.lineWidth = 22;
  ctx.beginPath();
  ctx.arc(W - 18, 22, 112, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(16,16,16,0.12)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(W - 18, 22, 86, 0, Math.PI * 2);
  ctx.stroke();

  // Top bar: original CoinwiseMark + MYCOINWISE. + RECORD / XX
  drawCoinwiseMarkCanvas(ctx, PAD, 20, 22, '#101010');
  ctx.fillStyle = '#101010';
  ctx.font = `800 14.5px ${fontHead}`;
  ctx.textBaseline = 'middle';
  ctx.fillText('MYCOINWISE.', PAD + 26, 30);

  ctx.textAlign = 'right';
  ctx.font = `600 11px ${fontMono}`;
  ctx.fillText(`RECORD / ${recordIdx}`, W - PAD, 30);
  ctx.textAlign = 'left';

  ctx.strokeStyle = 'rgba(16,16,16,0.16)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(PAD, 50);
  ctx.lineTo(W - PAD, 50);
  ctx.stroke();

  // Flow label
  ctx.fillStyle = '#101010';
  ctx.font = `800 11px ${fontHead}`;
  ctx.fillText(String(flowLabel).toUpperCase(), PAD, 76);

  // Oversized amount matching .sig-amount
  let amountSize = 48;
  ctx.font = `800 ${amountSize}px ${fontHead}`;
  while (amountSize > 26 && ctx.measureText(formattedSignedAmount).width > INNER_W) {
    amountSize -= 2;
    ctx.font = `800 ${amountSize}px ${fontHead}`;
  }
  ctx.fillText(formattedSignedAmount, PAD, 116);

  // Payee + Category / Payment Method
  ctx.font = `800 21px ${fontHead}`;
  payeeLines.forEach((ln, idx) => {
    ctx.fillText(ln, PAD, 156 + idx * 25);
  });
  const catY = 156 + payeeLines.length * 25 - 1;
  ctx.fillStyle = 'rgba(16,16,16,0.78)';
  ctx.font = `600 13.5px ${fontHead}`;
  ctx.fillText(`${category} / ${payMethod}`, PAD, catY);

  // Original direction arrow (bottom-right of hero)
  drawDirectionArrow(ctx, W - PAD - 38, heroH - 64, 38, Boolean(isIncome), '#101010');
  ctx.restore();

  // Transaction Anatomy section
  let y = heroH + 22;
  ctx.fillStyle = palette.muted;
  ctx.font = `700 10.5px ${fontHead}`;
  ctx.fillText('TRANSACTION ANATOMY', PAD, y);
  y += 28;

  // Date & Payment row
  ctx.fillStyle = palette.dateAccent;
  ctx.font = `800 38px ${fontHead}`;
  ctx.fillText(dayNum, PAD, y + 8);
  const dayW = ctx.measureText(dayNum).width;

  ctx.fillStyle = palette.text;
  ctx.font = `800 14.5px ${fontHead}`;
  ctx.fillText(String(monthName).toUpperCase(), PAD + dayW + 10, y - 2);
  ctx.fillStyle = palette.muted;
  ctx.font = `600 10.5px ${fontHead}`;
  ctx.fillText(String(yearWeekday).toUpperCase(), PAD + dayW + 10, y + 15);

  const divX = Math.max(PAD + 204, PAD + dayW + 144);
  ctx.strokeStyle = palette.divider;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(divX, y - 12);
  ctx.lineTo(divX, y + 24);
  ctx.stroke();

  ctx.fillStyle = palette.muted;
  ctx.font = `700 10px ${fontHead}`;
  ctx.fillText('PAYMENT VIA', divX + 14, y - 6);
  ctx.fillStyle = palette.text;
  ctx.font = `800 19px ${fontHead}`;
  ctx.fillText(payMethod, divX + 14, y + 14);

  y += 38;
  const drawRule = () => {
    ctx.strokeStyle = palette.divider;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(PAD, y);
    ctx.lineTo(W - PAD, y);
    ctx.stroke();
    y += 18;
  };
  drawRule();

  if (sourceLines.length) {
    ctx.fillStyle = palette.muted;
    ctx.font = `700 10px ${fontHead}`;
    ctx.fillText(String(sourceLabel).toUpperCase(), PAD, y);
    y += 18;
    ctx.fillStyle = palette.text;
    ctx.font = `700 15.5px ${fontHead}`;
    sourceLines.forEach((ln) => {
      ctx.fillText(ln, PAD, y);
      y += 21;
    });
    y += 4;
    drawRule();
  }

  if (budgetLink) {
    ctx.fillStyle = palette.muted;
    ctx.font = `700 10px ${fontHead}`;
    ctx.fillText('BUDGET LINK', PAD, y + 2);
    ctx.textAlign = 'right';
    ctx.fillStyle = palette.accentText;
    ctx.font = `700 14.5px ${fontHead}`;
    ctx.fillText(budgetLink, W - PAD, y + 2);
    ctx.textAlign = 'left';
    y += 18;
    drawRule();
  }

  if (noteLines.length) {
    ctx.fillStyle = palette.muted;
    ctx.font = `700 10px ${fontHead}`;
    ctx.fillText('NOTE', PAD, y);
    y += 18;
    ctx.fillStyle = palette.text;
    ctx.font = `700 14.5px ${fontHead}`;
    noteLines.forEach((ln) => {
      ctx.fillText(ln, PAD, y);
      y += 21;
    });
    y += 4;
    drawRule();
  }

  if (cleanTags.length) {
    ctx.fillStyle = palette.muted;
    ctx.font = `700 10px ${fontHead}`;
    ctx.fillText('TAGS', PAD, y);
    y += 14;
    let txX = PAD;
    ctx.font = `600 11.5px ${fontHead}`;
    cleanTags.forEach((tg) => {
      const label = `#${tg}`;
      const tw = ctx.measureText(label).width + 20;
      if (txX > PAD && txX + tw > W - PAD) {
        txX = PAD;
        y += 30;
      }
      roundRect(ctx, txX, y, tw, 24, 12);
      ctx.fillStyle = palette.chipBg;
      ctx.fill();
      ctx.strokeStyle = palette.chipBorder;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = palette.chipText;
      ctx.fillText(label, txX + 10, y + 12.5);
      txX += tw + 6;
    });
    y += 38;
    drawRule();
  }

  // Reference
  ctx.fillStyle = palette.muted;
  ctx.font = `700 10px ${fontHead}`;
  ctx.fillText('TRANSACTION REFERENCE', PAD, y);
  y += 20;
  ctx.fillStyle = palette.dateAccent;
  ctx.font = `600 15.5px ${fontMono}`;
  ctx.fillText(String(refId).slice(0, 36), PAD, y);
  y += 24;

  // Dashed footer divider
  ctx.save();
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = palette.divider;
  ctx.beginPath();
  ctx.moveTo(PAD, y);
  ctx.lineTo(W - PAD, y);
  ctx.stroke();
  ctx.restore();

  y += 20;
  ctx.fillStyle = palette.muted;
  ctx.font = `700 10px ${fontHead}`;
  ctx.fillText('PERSONAL FINANCIAL RECORD', PAD, y);

  ctx.beginPath();
  ctx.arc(W - PAD - 5, y, 5, 0, Math.PI * 2);
  ctx.fillStyle = '#dafc88';
  ctx.fill();

  ctx.restore();

  // Outer card border
  roundRect(ctx, 0.5, 0.5, W - 1, H - 1, 26);
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 1;
  ctx.stroke();

  const blob = await new Promise((resolve, reject) => {
    if (typeof canvas.toBlob === 'function') {
      canvas.toBlob((b) => {
        if (b) resolve(b);
        else reject(new Error('Failed to encode receipt image.'));
      }, 'image/png');
    } else {
      try {
        const dataUrl = canvas.toDataURL('image/png');
        const arr = dataUrl.split(',');
        const mime = arr[0].match(/:(.*?);/)[1];
        const bstr = atob(arr[1]);
        const u8arr = new Uint8Array(bstr.length);
        for (let i = 0; i < bstr.length; i += 1) u8arr[i] = bstr.charCodeAt(i);
        resolve(new Blob([u8arr], { type: mime }));
      } catch (err) {
        reject(err);
      }
    }
  });

  const asset = { blob, width: W, height: H };
  if (receiptAssetCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = receiptAssetCache.keys().next().value;
    receiptAssetCache.delete(oldestKey);
  }
  receiptAssetCache.set(cacheKey, asset);
  return asset;
}

/** Backwards-compatible wrapper returning just the PNG Blob. */
export async function generateReceiptImageBlob(descriptor = {}) {
  const { blob } = await generateReceiptAsset(descriptor);
  return blob;
}

/** Trigger a single safe browser download with delayed revoke for mobile Safari. */
export const downloadBlobFile = (blob, fileName) => {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new Error('File downloads are unavailable in this browser.');
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 10000);
};

/**
 * Copy the receipt PNG image directly to the clipboard.
 * Never silently downloads on unsupported browsers.
 */
export async function copyReceiptImageToClipboard(descriptor) {
  if (
    typeof navigator === 'undefined' ||
    !navigator.clipboard ||
    typeof navigator.clipboard.write !== 'function' ||
    typeof ClipboardItem === 'undefined'
  ) {
    return { supported: false, copied: false };
  }
  const { blob } = await generateReceiptAsset(descriptor);
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
  return { supported: true, copied: true };
}

/**
 * Export the EXACT Signature Receipt as a receipt-sized PDF matching its
 * natural proportions, active theme, Unicode currency symbols, and branding.
 */
export async function exportSignatureReceiptPDF(descriptor) {
  const { blob, width, height } = await generateReceiptAsset(descriptor);
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Failed to read receipt image for PDF.'));
    reader.readAsDataURL(blob);
  });

  const jsPdfMod = await import('jspdf');
  const jsPDF =
    typeof jsPdfMod.default === 'function'
      ? jsPdfMod.default
      : jsPdfMod.jsPDF || jsPdfMod.default?.jsPDF || jsPdfMod.default?.default;

  // Natural receipt-sized page (105mm wide × exact proportional height)
  const pdfW = 105;
  const pdfH = Number(((height / width) * pdfW).toFixed(2));
  const bg = descriptor.darkMode ? [9, 9, 9] : [255, 255, 255];

  const doc = new jsPDF({
    orientation: pdfH >= pdfW ? 'portrait' : 'landscape',
    unit: 'mm',
    format: [pdfW, pdfH],
    compress: true,
  });
  doc.setFillColor(bg[0], bg[1], bg[2]);
  doc.rect(0, 0, pdfW, pdfH, 'F');
  doc.addImage(dataUrl, 'PNG', 0, 0, pdfW, pdfH, undefined, 'FAST');

  const fileName = sanitizeReceiptFileName(descriptor.refId || 'record', 'pdf');
  const pdfBlob = doc.output('blob');
  downloadBlobFile(pdfBlob, fileName);
  return { success: true, fileName };
}
