"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  PersistedScrollPositions,
  findMainScrollContainer,
  readPageRecord,
  replaceUrlQueryParams,
  writePageRecord,
} from "@/lib/page-state";

export interface UsePersistentPageStateOptions<T extends Record<string, any>> {
  pageKey: string;
  defaults: T;
  /** Optional list of keys whose scalar string values also sync to URL query params */
  urlKeys?: Array<keyof T & string>;
}

/**
 * Persists page filter / tab / sort / pagination state per browser tab via sessionStorage
 * (+ optional URL query param sync), with SSR-safe synchronous client hydration in useLayoutEffect.
 */
export function usePersistentPageState<T extends Record<string, any>>({
  pageKey,
  defaults,
  urlKeys,
}: UsePersistentPageStateOptions<T>) {
  const [state, setStateInternal] = useState<T>(defaults);
  const [hydrated, setHydrated] = useState<boolean>(false);
  const defaultsRef = useRef<T>(defaults);
  defaultsRef.current = defaults;
  const urlKeysRef = useRef<string[] | undefined>(urlKeys);
  urlKeysRef.current = urlKeys;

  // Hydrate before paint on mount / browser Back-Forward navigation
  useLayoutEffect(() => {
    const stored = readPageRecord<T>(pageKey)?.state;
    const urlOverrides: Partial<T> = {};

    if (typeof window !== "undefined" && urlKeysRef.current?.length) {
      const sp = new URLSearchParams(window.location.search);
      for (const k of urlKeysRef.current) {
        const v = sp.get(k);
        if (v !== null && v !== "") {
          const defVal = defaultsRef.current[k];
          if (typeof defVal === "number") {
            const n = Number(v);
            if (Number.isFinite(n) && n > 0) {
              (urlOverrides as Record<string, unknown>)[k] = n;
            }
          } else {
            (urlOverrides as Record<string, unknown>)[k] = v;
          }
        }
      }
    }

    const merged: T = {
      ...defaultsRef.current,
      ...(stored || {}),
      ...urlOverrides,
    };
    setStateInternal(merged);
    setHydrated(true);
  }, [pageKey]);

  const persistState = useCallback(
    (next: T) => {
      writePageRecord<T>(pageKey, (prev) => ({
        ...prev,
        state: next,
      }));
      if (urlKeysRef.current?.length) {
        const urlUpdates: Record<string, string | null> = {};
        const defMap: Record<string, string> = {};
        for (const k of urlKeysRef.current) {
          const v = next[k];
          urlUpdates[k] = v === undefined || v === null ? null : String(v);
          const dv = defaultsRef.current[k];
          if (dv !== undefined && dv !== null) {
            defMap[k] = String(dv);
          }
        }
        replaceUrlQueryParams(urlUpdates, defMap);
      }
    },
    [pageKey]
  );

  const setState = useCallback(
    (updater: T | ((prev: T) => T)) => {
      setStateInternal((prev) => {
        const next =
          typeof updater === "function"
            ? (updater as (p: T) => T)(prev)
            : updater;
        persistState(next);
        return next;
      });
    },
    [persistState]
  );

  const updateFields = useCallback(
    (patch: Partial<T>) => {
      setState((prev) => ({ ...prev, ...patch }));
    },
    [setState]
  );

  const resetState = useCallback(
    (overrides?: Partial<T>) => {
      const next = { ...defaultsRef.current, ...(overrides || {}) };
      setStateInternal(next);
      persistState(next);
    },
    [persistState]
  );

  return {
    state,
    setState,
    updateFields,
    resetState,
    hydrated,
  };
}

export function useDebouncedValue<T>(value: T, delayMs: number = 250): T {
  const [debounced, setDebounced] = useState<T>(value);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebounced(value);
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);

  return debounced;
}

export interface UseScrollRestorationOptions {
  pageKey: string;
  isReady: boolean;
  tableRef?: React.RefObject<HTMLDivElement | null>;
}

/**
 * Restores main viewport and optional table scroll positions after async data finishes loading,
 * and saves subsequent scroll offsets cleanly without overriding user scrolling.
 */
export function useScrollRestoration({
  pageKey,
  isReady,
  tableRef,
}: UseScrollRestorationOptions) {
  const restoredForKeyRef = useRef<string | null>(null);
  const rafSaveRef = useRef<number | null>(null);

  // Reset restoration marker if route pageKey changes
  useEffect(() => {
    restoredForKeyRef.current = null;
  }, [pageKey]);

  const captureAndSave = useCallback(() => {
    const mainEl = findMainScrollContainer();
    const tableEl = tableRef?.current || null;
    const scroll: PersistedScrollPositions = {
      mainTop: mainEl ? mainEl.scrollTop : window.scrollY,
      tableTop: tableEl ? tableEl.scrollTop : undefined,
      tableLeft: tableEl ? tableEl.scrollLeft : undefined,
    };
    writePageRecord(pageKey, (prev) => ({
      ...prev,
      scroll,
    }));
  }, [pageKey, tableRef]);

  // Listen to scroll events on main + table + window
  useEffect(() => {
    const scheduleSave = () => {
      if (rafSaveRef.current !== null) return;
      rafSaveRef.current = window.requestAnimationFrame(() => {
        rafSaveRef.current = null;
        captureAndSave();
      });
    };

    const mainEl = findMainScrollContainer();
    const tableEl = tableRef?.current || null;

    mainEl?.addEventListener("scroll", scheduleSave, { passive: true });
    tableEl?.addEventListener("scroll", scheduleSave, { passive: true });
    window.addEventListener("scroll", scheduleSave, { passive: true });
    window.addEventListener("pagehide", captureAndSave);

    return () => {
      if (rafSaveRef.current !== null) {
        window.cancelAnimationFrame(rafSaveRef.current);
        rafSaveRef.current = null;
      }
      mainEl?.removeEventListener("scroll", scheduleSave);
      tableEl?.removeEventListener("scroll", scheduleSave);
      window.removeEventListener("scroll", scheduleSave);
      window.removeEventListener("pagehide", captureAndSave);
    };
  }, [captureAndSave, isReady, tableRef]);

  // Restore saved scroll coordinates exactly once when data is ready
  useEffect(() => {
    if (!isReady) return;
    if (restoredForKeyRef.current === pageKey) return;

    const savedScroll = readPageRecord(pageKey)?.scroll;
    restoredForKeyRef.current = pageKey;
    if (!savedScroll) return;

    let attempts = 0;
    let rafId = 0;
    const apply = () => {
      const mainEl = findMainScrollContainer();
      const tableEl = tableRef?.current || null;

      if (typeof savedScroll.mainTop === "number" && savedScroll.mainTop > 0) {
        if (mainEl) {
          mainEl.scrollTop = savedScroll.mainTop;
        } else {
          window.scrollTo({ top: savedScroll.mainTop, behavior: "auto" });
        }
      }
      if (tableEl) {
        if (typeof savedScroll.tableTop === "number" && savedScroll.tableTop > 0) {
          tableEl.scrollTop = savedScroll.tableTop;
        }
        if (typeof savedScroll.tableLeft === "number" && savedScroll.tableLeft > 0) {
          tableEl.scrollLeft = savedScroll.tableLeft;
        }
      }

      attempts += 1;
      const needMoreMain =
        typeof savedScroll.mainTop === "number" &&
        savedScroll.mainTop > 0 &&
        mainEl &&
        Math.abs(mainEl.scrollTop - savedScroll.mainTop) > 4 &&
        mainEl.scrollHeight > mainEl.clientHeight;
      const needMoreTable =
        typeof savedScroll.tableTop === "number" &&
        savedScroll.tableTop > 0 &&
        tableEl &&
        Math.abs(tableEl.scrollTop - savedScroll.tableTop) > 4 &&
        tableEl.scrollHeight > tableEl.clientHeight;

      if (attempts < 4 && (needMoreMain || needMoreTable)) {
        rafId = window.requestAnimationFrame(apply);
      }
    };

    rafId = window.requestAnimationFrame(apply);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [isReady, pageKey, tableRef]);
}
