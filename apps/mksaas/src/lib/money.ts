/**
 * 金额精度安全工具
 *
 * 约定：金额以「分」为单位的整数存储和计算，只在输入/展示时和「元」互转。
 * 实现不使用浮点除法/乘法，避免 `0.1 + 0.2 !== 0.3` 这类精度问题。
 */

const CURRENCY_SYMBOL = '¥';

/**
 * 分 → 元字符串（不含货币符号）
 *
 * 1999 → "19.99"
 * 5 → "0.05"
 * -1999 → "-19.99"
 */
export function centsToYuan(cents: number): string {
  if (!Number.isSafeInteger(cents)) {
    throw new RangeError(`金额必须是安全整数（分）：${cents}`);
  }

  const sign = cents < 0 ? '-' : '';
  const digits = String(Math.abs(cents)).padStart(3, '0');

  return `${sign}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

/**
 * 元 → 分（整数）
 *
 * "19.99" → 1999
 * "19.9" → 1990
 * "19" → 1900
 * 19.99 → 1999
 *
 * 小数超过两位会抛错，不做静默四舍五入。
 */
export function yuanToCents(yuan: string | number): number {
  const text = String(yuan).trim();
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(text);

  if (!match) {
    throw new Error(`无法解析金额：${yuan}`);
  }

  const [, sign, integerPart, fractionPart = ''] = match;
  const cents = Number(integerPart) * 100 + Number(fractionPart.padEnd(2, '0'));

  if (!Number.isSafeInteger(cents)) {
    throw new RangeError(`金额超出安全范围：${yuan}`);
  }

  return sign ? -cents : cents;
}

/**
 * 分 → 人民币显示字符串
 *
 * 1999 → "¥19.99"
 * 123456789 → "¥1,234,567.89"
 */
export function formatCNY(cents: number): string {
  const value = centsToYuan(cents);
  const negative = value.startsWith('-');
  const [integer, fraction] = (negative ? value.slice(1) : value).split('.');
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',');

  return `${negative ? '-' : ''}${CURRENCY_SYMBOL}${grouped}.${fraction}`;
}
