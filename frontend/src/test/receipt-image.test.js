import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  sanitizeReceiptFileName,
  formatReceiptAmount,
  buildReceiptShareText,
  clearReceiptImageCache,
  copyReceiptImageToClipboard,
  getCurrencyDecimals,
  RECEIPT_EXPORT_WIDTH,
  RECEIPT_EXPORT_SCALE,
} from '../utils/receiptImage';

describe('receiptImage helpers', () => {
  afterEach(() => {
    clearReceiptImageCache();
    vi.restoreAllMocks();
  });

  it('sanitizes unsafe path characters in file names', () => {
    expect(sanitizeReceiptFileName('TXN/2026:01 *?<>', 'png')).toBe('MyCoinwise_Receipt_TXN_2026_01.png');
    expect(sanitizeReceiptFileName('', 'pdf')).toBe('MyCoinwise_Receipt_receipt.pdf');
  });

  it('exports unified high-resolution receipt dimensions', () => {
    expect(RECEIPT_EXPORT_WIDTH).toBe(420);
    expect(RECEIPT_EXPORT_SCALE).toBe(3);
  });

  it('respects 0-decimal and 3-decimal ISO currencies like JPY, KRW, and KWD', () => {
    expect(getCurrencyDecimals('JPY')).toBe(0);
    expect(getCurrencyDecimals('INR')).toBe(2);
    expect(getCurrencyDecimals('KWD')).toBe(3);
    expect(formatReceiptAmount(1234.56, 'JPY', '¥', 'en-US')).toBe('¥1,235');
    expect(formatReceiptAmount(45, 'INR', '₹', 'en-IN')).toBe('₹45.00');
    expect(formatReceiptAmount(12.345, 'KWD', 'KD ', 'en-US')).toBe('KD 12.345');
    expect(formatReceiptAmount(1.5, 'BHD', 'BD ', 'en-US')).toBe('BD 1.500');
  });

  it('builds privacy-conscious share text without internal DB fields', () => {
    const text = buildReceiptShareText({
      flowLabel: 'Outgoing / Expense',
      formattedSignedAmount: '-₹45.00',
      payee: 'NANCY',
      category: 'Groceries',
      payMethod: 'UPI',
      dateLabel: '2026-12-08',
      refId: '634202003633',
    });
    expect(text).toContain('MyCoinwise Receipt');
    expect(text).toContain('-₹45.00');
    expect(text).toContain('Ref: 634202003633');
    expect(text).not.toContain('507f1f77');
  });

  it('reports unsupported cleanly when ClipboardItem image copy is unavailable (no silent download)', async () => {
    const originalClipboard = navigator.clipboard;
    const originalClipboardItem = globalThis.ClipboardItem;
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    delete globalThis.ClipboardItem;
    const createObjUrlSpy = vi.spyOn(URL, 'createObjectURL');
    try {
      const result = await copyReceiptImageToClipboard({ refId: 'test-no-clip' });
      expect(result).toEqual({ supported: false, copied: false });
      expect(createObjUrlSpy).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(navigator, 'clipboard', { value: originalClipboard, configurable: true });
      if (originalClipboardItem !== undefined) {
        globalThis.ClipboardItem = originalClipboardItem;
      }
    }
  });
});
