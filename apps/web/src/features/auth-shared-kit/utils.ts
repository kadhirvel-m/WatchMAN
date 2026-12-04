'use client';
import { useEffect, useState } from 'react';

/** Maps Tamil (௦–௯), Devanagari, Arabic-Indic and full-width digits to ASCII, then keeps digits only. */
export function normaliseDigits(input: string): string {
  const ranges = [0x0be6, 0x0966, 0x0660, 0x06f0, 0xff10];
  let out = '';
  for (const ch of input) {
    const cp = ch.codePointAt(0)!;
    const base = ranges.find((r) => cp >= r && cp <= r + 9);
    if (base !== undefined) out += String(cp - base);
    else if (ch >= '0' && ch <= '9') out += ch;
  }
  return out;
}

/** Seconds remaining until `until` (epoch ms), ticking every second; 0 once passed. */
export function useCountdown(until: number | null): number {
  const [now, setNow] = useState(nowMs);
  useEffect(() => {
    if (!until) return;
    const tick = () => {
      const n = nowMs();
      setNow(n);
      if (n >= until) clearInterval(t);
    };
    const first = setTimeout(tick, 0);
    const t = setInterval(tick, 1000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [until]);
  // `now` can be one frame stale when `until` changes; the immediate tick corrects it.
  return until ? Math.max(0, Math.ceil((until - now) / 1000)) : 0;
}

/** Current epoch ms; a named helper so event handlers and actions can stamp times. */
export function nowMs(): number {
  return Date.now();
}

/** m:ss for countdowns. */
export function clock(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** "+91 ••••• •3210" — only the last four digits of a phone are ever shown. */
export function maskPhone(last4: string | null | undefined): string {
  return last4 ? `+91 ••••• •${last4}` : '—';
}

/** Groups a base32 secret in blocks of four for manual entry. */
export function groupSecret(secret: string): string {
  return secret.replace(/\s+/g, '').replace(/(.{4})/g, '$1 ').trim();
}

export interface PasswordCheck {
  length: boolean;
  mixed: boolean;
  number: boolean;
  symbol: boolean;
  common: boolean;
  personal: boolean;
}

/** A small local deny-list; the auth backend additionally checks breached-password corpora. */
const COMMON = ['password', 'password1', '12345678', '123456789', 'qwerty123', 'iloveyou', 'admin123', 'welcome1', 'watchman', 'chennai123', 'india123', 'abcd1234', 'letmein1', 'lakshmi123'];

export function checkPassword(pw: string, personal: string[] = []): PasswordCheck {
  const lower = pw.toLowerCase();
  return {
    length: pw.length >= 10,
    mixed: /[a-z]/.test(pw) && /[A-Z]/.test(pw),
    number: /\d/.test(pw),
    symbol: /[^A-Za-z0-9]/.test(pw),
    common: pw.length > 0 && !COMMON.some((c) => lower.includes(c)),
    personal: pw.length > 0 && !personal.filter((p) => p.length >= 3).some((p) => lower.includes(p.toLowerCase())),
  };
}

/** 0–4 strength score from the policy checks. */
export function passwordScore(c: PasswordCheck): number {
  if (!c.length || !c.common || !c.personal) return Math.min(1, [c.mixed, c.number, c.symbol].filter(Boolean).length);
  return 1 + [c.mixed, c.number, c.symbol].filter(Boolean).length;
}

export const passwordAcceptable = (c: PasswordCheck) => c.length && c.common && c.personal && [c.mixed, c.number, c.symbol].filter(Boolean).length >= 2;
