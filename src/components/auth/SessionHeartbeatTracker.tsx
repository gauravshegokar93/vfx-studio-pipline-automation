"use client";

import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';
import { useAuth } from '@/context/AuthContext';
import { apiClient } from '@/services/apiClient';
import { API_BASE_URL } from '@/config/api';
import { useLuminaStore } from '@/lib/store';

const ACTIVE_TABS_KEY = 'vfx-monitoring-active-tabs';
const HEARTBEAT_INTERVAL_MS = 45 * 1000;
const TAB_STALE_MS = 100 * 1000;

function getOrCreateTabId(): string {
  if (typeof window === 'undefined') return 'ssr';
  let tabId = sessionStorage.getItem('vfx-tab-id');
  if (!tabId) {
    tabId = `tab_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    sessionStorage.setItem('vfx-tab-id', tabId);
  }
  return tabId;
}

function readActiveTabs(): Record<string, number> {
  try {
    const raw = localStorage.getItem(ACTIVE_TABS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    const now = Date.now();
    const cleaned: Record<string, number> = {};
    Object.entries(parsed).forEach(([k, ts]) => {
      if (typeof ts === 'number' && now - ts < TAB_STALE_MS) {
        cleaned[k] = ts;
      }
    });
    return cleaned;
  } catch {
    return {};
  }
}

function writeActiveTab(tabId: string) {
  try {
    const tabs = readActiveTabs();
    tabs[tabId] = Date.now();
    localStorage.setItem(ACTIVE_TABS_KEY, JSON.stringify(tabs));
  } catch {
    // ignore storage errors
  }
}

function removeActiveTab(tabId: string): boolean {
  try {
    const tabs = readActiveTabs();
    delete tabs[tabId];
    localStorage.setItem(ACTIVE_TABS_KEY, JSON.stringify(tabs));
    return Object.keys(tabs).length === 0;
  } catch {
    return true;
  }
}

export function SessionHeartbeatTracker() {
  const { isAuthenticated, token } = useAuth();
  const pathname = usePathname();
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;

  useEffect(() => {
    if (!isAuthenticated || !token) return;

    const tabId = getOrCreateTabId();

    const sendHeartbeat = () => {
      writeActiveTab(tabId);
      apiClient
        .post('/artist-monitoring/session/heartbeat', {
          tabId,
          screen: pathnameRef.current || '/'
        })
        .catch(() => {
          // Silently ignore background heartbeat failures to preserve UX
        });
    };

    // Initial heartbeat immediately on mount/login
    sendHeartbeat();

    const intervalId = setInterval(sendHeartbeat, HEARTBEAT_INTERVAL_MS);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        sendHeartbeat();
      }
    };

    const handleBeforeUnload = () => {
      const isLastTab = removeActiveTab(tabId);
      const currentToken = useLuminaStore.getState().accessToken || token;
      if (!currentToken) return;

      try {
        fetch(`${API_BASE_URL}/artist-monitoring/session/tab-close`, {
          method: 'POST',
          keepalive: true,
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${currentToken}`
          },
          body: JSON.stringify({ tabId, isLastTab })
        }).catch(() => {});
      } catch {
        // Ignore unload errors
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('pagehide', handleBeforeUnload);
    window.addEventListener('beforeunload', handleBeforeUnload);

    return () => {
      clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('pagehide', handleBeforeUnload);
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [isAuthenticated, token]);

  return null;
}
