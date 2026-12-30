"use client";

export interface PersistedScrollPositions {
  mainTop?: number;
  tableTop?: number;
  tableLeft?: number;
}

export interface PersistedPageRecord<T = Record<string, unknown>> {
  ownerUserId?: string;
  state?: Partial<T>;
  scroll?: PersistedScrollPositions;
  updatedAt?: number;
}

const STORAGE_PREFIX = "vfx-erp-page:v1:";
const SIDEBAR_STORAGE_PREFIX = "vfx-erp-sidebar:v1:";

export function getActiveUserScopeId(): string {
  if (typeof window === "undefined") return "anon";
  try {
    const rawSession = window.localStorage.getItem("vfx-auth-session");
    if (rawSession) {
      const parsed = JSON.parse(rawSession);
      const id =
        parsed?.user?.userId ??
        parsed?.user?.id ??
        parsed?.userId ??
        null;
      if (id !== null && id !== undefined && String(id).trim() !== "") {
        return String(id).trim();
      }
    }
    const rawUser = window.localStorage.getItem("user");
    if (rawUser) {
      const parsedUser = JSON.parse(rawUser);
      const id = parsedUser?.userId ?? parsedUser?.id ?? null;
      if (id !== null && id !== undefined && String(id).trim() !== "") {
        return String(id).trim();
      }
    }
  } catch {
    // Ignore storage read errors
  }
  return "anon";
}

export function clearAllPersistedPageStates(): void {
  if (typeof window === "undefined") return;
  try {
    for (let i = window.sessionStorage.length - 1; i >= 0; i -= 1) {
      const key = window.sessionStorage.key(i);
      if (
        key &&
        (key.startsWith(STORAGE_PREFIX) || key.startsWith(SIDEBAR_STORAGE_PREFIX))
      ) {
        window.sessionStorage.removeItem(key);
      }
    }
  } catch {
    // Ignore storage errors
  }
}

const FORBIDDEN_KEYS = new Set([
  "token",
  "refreshToken",
  "password",
  "passwordHash",
  "secret",
  "authorization",
]);

function sanitizeStateObject(obj: unknown): unknown {
  if (obj === null || typeof obj !== "object") return obj;
  if (Array.isArray(obj)) return obj.map(sanitizeStateObject);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (FORBIDDEN_KEYS.has(k) || FORBIDDEN_KEYS.has(k.toLowerCase())) continue;
    out[k] = sanitizeStateObject(v);
  }
  return out;
}

export function getStorageKey(pageKey: string, userId?: string): string {
  const uid = userId || getActiveUserScopeId();
  return `${STORAGE_PREFIX}${uid}:${pageKey}`;
}

export function readPageRecord<T = Record<string, unknown>>(
  pageKey: string
): PersistedPageRecord<T> | null {
  if (typeof window === "undefined") return null;
  try {
    const uid = getActiveUserScopeId();
    if (uid === "anon") return null;
    const key = getStorageKey(pageKey, uid);
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    if (parsed.ownerUserId && String(parsed.ownerUserId) !== uid) {
      window.sessionStorage.removeItem(key);
      return null;
    }
    return parsed as PersistedPageRecord<T>;
  } catch {
    return null;
  }
}

export function writePageRecord<T = Record<string, unknown>>(
  pageKey: string,
  updater: (prev: PersistedPageRecord<T>) => PersistedPageRecord<T>
): void {
  if (typeof window === "undefined") return;
  try {
    const uid = getActiveUserScopeId();
    if (uid === "anon") return;
    const existing = readPageRecord<T>(pageKey) || {};
    const next = updater(existing);
    const safeRecord: PersistedPageRecord<T> = {
      ...next,
      ownerUserId: uid,
      state: next.state
        ? (sanitizeStateObject(next.state) as Partial<T>)
        : undefined,
      updatedAt: Date.now(),
    };
    window.sessionStorage.setItem(
      getStorageKey(pageKey, uid),
      JSON.stringify(safeRecord)
    );
  } catch {
    // Ignore sessionStorage quota or private-mode errors gracefully
  }
}

export function clearPageRecord(pageKey: string): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(getStorageKey(pageKey));
  } catch {
    // Ignore storage errors
  }
}

/**
 * Updates URL search parameters using history.replaceState (never pushState)
 * while preserving Next.js App Router internal history.state so Browser Back/Forward
 * always steps between pages cleanly rather than replaying filter micro-changes.
 */
export function replaceUrlQueryParams(
  updates: Record<string, string | null | undefined>,
  defaults?: Record<string, string>
): void {
  if (typeof window === "undefined") return;
  try {
    const url = new URL(window.location.href);
    let changed = false;
    for (const [key, rawVal] of Object.entries(updates)) {
      const val = rawVal == null ? "" : String(rawVal);
      const def = defaults?.[key];
      const shouldOmit = val === "" || (def !== undefined && val === def);
      const existing = url.searchParams.get(key);
      if (shouldOmit) {
        if (existing !== null) {
          url.searchParams.delete(key);
          changed = true;
        }
      } else if (existing !== val) {
        url.searchParams.set(key, val);
        changed = true;
      }
    }
    if (changed) {
      const nextRelative = `${url.pathname}${url.search}${url.hash}`;
      window.history.replaceState(window.history.state, "", nextRelative);
    }
  } catch {
    // Ignore invalid URL errors
  }
}

export function findMainScrollContainer(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  return (
    (document.querySelector('[data-app-scroll-container="main"]') as HTMLElement | null) ||
    (document.querySelector("main") as HTMLElement | null)
  );
}
